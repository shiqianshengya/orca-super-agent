#pragma once
// Local bounded raw BGRA video sideband. No networking, file output, model or input.
// The caller retains the existing independent authorized capture lifetime.
#include <windows.h>
#include <d3d11.h>
#include <winrt/base.h>
#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstdint>
#include <functional>
#include <mutex>
#include <string>
#include <thread>
#include <vector>
#include <algorithm>
#include <stdexcept>
#include <cstring>

namespace orca_video {
constexpr uint32_t HeaderBytes=80, MaxWidth=640, MaxHeight=360;
constexpr uint64_t MaxPixels=uint64_t(MaxWidth)*MaxHeight*4;
inline bool tokenValid(const std::string& token) {return token.size()==32&&token.find_first_not_of("0123456789abcdef")==std::string::npos;}
inline void wipe(std::vector<uint8_t>& data) noexcept {if(!data.empty())SecureZeroMemory(data.data(),data.size());data.clear();}
inline void put32(uint8_t* p,uint32_t value) noexcept {for(unsigned i=0;i<4;++i)p[i]=uint8_t(value>>(i*8));}
inline void put64(uint8_t* p,uint64_t value) noexcept {for(unsigned i=0;i<8;++i)p[i]=uint8_t(value>>(i*8));}
struct Packet {
 uint64_t seq=0,timestamp=0,drops=0;uint32_t width=0,height=0,flags=0;
 std::vector<uint8_t> pixels;
 Packet()=default;Packet(Packet&&)=default;Packet& operator=(Packet&&)=default;
 Packet(const Packet&)=delete;Packet& operator=(const Packet&)=delete;
 ~Packet(){wipe(pixels);}
};
class FrameWriter {
 HANDLE pipe=nullptr;std::string token;std::function<bool()> live;
 std::mutex mutex;std::condition_variable wake;Packet latest;bool waiting=false;
 std::atomic<bool> stopped{false},broken{false};std::atomic<uint64_t> dropped{0};
 std::thread worker;
 bool writable()const noexcept {try{return !stopped.load()&&live&&live();}catch(...){return false;}}
 bool writeAll(const uint8_t* data,size_t size) noexcept {
  while(size){if(!writable())return false;DWORD done=0;const DWORD chunk=static_cast<DWORD>(std::min<size_t>(size,65536));
   if(!WriteFile(pipe,data,chunk,&done,nullptr)||done==0||done>chunk)return false;
   data+=done;size-=done;}return true;
 }
 void run() noexcept {
  for(;;){Packet p;{std::unique_lock<std::mutex> lock(mutex);wake.wait(lock,[this]{return stopped||waiting;});
   if(stopped)break;p=std::move(latest);waiting=false;}
   if(!writable())break;
   uint8_t h[HeaderBytes]={};memcpy(h,"OLV1",4);put32(h+4,HeaderBytes);put64(h+8,p.seq);put64(h+16,p.timestamp);
   put64(h+24,p.drops+dropped.load());put32(h+32,p.width);put32(h+36,p.height);put32(h+40,static_cast<uint32_t>(p.pixels.size()));
   put32(h+44,p.flags);memcpy(h+48,token.data(),32);
   if(!writeAll(h,sizeof(h))||!writeAll(p.pixels.data(),p.pixels.size())){if(!stopped)broken=true;break;}
  }
  std::lock_guard<std::mutex> lock(mutex);wipe(latest.pixels);waiting=false;
 }
public:
 FrameWriter()=default;FrameWriter(FrameWriter const&)=delete;FrameWriter& operator=(FrameWriter const&)=delete;
 ~FrameWriter(){stop();}
 void start(HANDLE output,const std::string& generation,std::function<bool()> predicate){
  if(worker.joinable()||stopped||output==nullptr||output==INVALID_HANDLE_VALUE||GetFileType(output)!=FILE_TYPE_PIPE||!tokenValid(generation)||!predicate)throw std::runtime_error("video pipe authority");
  pipe=output;token=generation;live=std::move(predicate);worker=std::thread([this]{run();});
 }
 bool failed()const noexcept{return broken.load();}
 void offer(Packet&& p) noexcept {
  if(!writable()||p.width==0||p.width>MaxWidth||p.height==0||p.height>MaxHeight||p.pixels.size()!=uint64_t(p.width)*p.height*4||p.pixels.size()>MaxPixels||!p.seq||!p.timestamp||p.flags>1){wipe(p.pixels);return;}
  std::unique_lock<std::mutex> lock(mutex,std::try_to_lock);if(!lock.owns_lock()){++dropped;wipe(p.pixels);return;}
  if(!writable()){wipe(p.pixels);return;}
  if(waiting){wipe(latest.pixels);++dropped;}
  latest=std::move(p);waiting=true;wake.notify_one();
 }
 void stop() noexcept {
  stopped=true;{std::lock_guard<std::mutex> lock(mutex);wipe(latest.pixels);waiting=false;}wake.notify_all();
  if(worker.joinable()){
   // A stalled local consumer cannot hold a capture lifetime open. Cancel only
   // this process's own writer. The outer owned-job watchdog remains independent.
   HANDLE h=worker.native_handle();
   for(unsigned i=0;i<20&&WaitForSingleObject(h,0)==WAIT_TIMEOUT;++i){CancelSynchronousIo(h);if(WaitForSingleObject(h,40)!=WAIT_TIMEOUT)break;}
   if(WaitForSingleObject(h,0)==WAIT_TIMEOUT)TerminateProcess(GetCurrentProcess(),25);
   worker.join();
  }
 }
};
// Actual WGC texture readback: one non-blocking GPU sample in flight, latest
// bounded frame, no history, no synthetic duplicates. Sampling uses each real
// captured D3D texture/SystemRelativeTime; changed is a pixel fingerprint hint.
class WgcStream {
 winrt::com_ptr<ID3D11Texture2D> staging;
 ID3D11DeviceContext* context=nullptr;FrameWriter writer;
 uint32_t width=0,height=0,outWidth=0,outHeight=0;
 uint64_t seq=0,pendingTime=0,lastTime=0,dropCount=0,previous=0;
 bool pending=false,hasPrevious=false;
 std::chrono::steady_clock::time_point last=std::chrono::steady_clock::time_point::min();
 std::function<bool()> live;
 bool valid()const noexcept {try{return live&&live()&&!writer.failed();}catch(...){return false;}}
 void flushPending(){
  D3D11_MAPPED_SUBRESOURCE m{};
  const HRESULT hr=context->Map(staging.get(),0,D3D11_MAP_READ,D3D11_MAP_FLAG_DO_NOT_WAIT,&m);
  if(hr==DXGI_ERROR_WAS_STILL_DRAWING){++dropCount;return;}
  winrt::check_hresult(hr);Packet packet;
  try {
   packet.seq=++seq;packet.timestamp=pendingTime;packet.drops=dropCount;packet.width=outWidth;packet.height=outHeight;
   packet.pixels.resize(static_cast<size_t>(outWidth)*outHeight*4);
   for(uint32_t y=0;y<outHeight;++y){
    const uint32_t sy=static_cast<uint32_t>(uint64_t(y)*height/outHeight);
    const auto* src=static_cast<const uint8_t*>(m.pData)+size_t(sy)*m.RowPitch;
    auto* dest=packet.pixels.data()+size_t(y)*outWidth*4;
    for(uint32_t x=0;x<outWidth;++x){const uint32_t sx=static_cast<uint32_t>(uint64_t(x)*width/outWidth);memcpy(dest+size_t(x)*4,src+size_t(sx)*4,4);}
   }
  }catch(...){context->Unmap(staging.get(),0);pending=false;throw;}
  context->Unmap(staging.get(),0);pending=false;
  if(!valid())return;
  uint64_t digest=1469598103934665603ull;for(uint8_t v:packet.pixels){digest^=v;digest*=1099511628211ull;}
  packet.flags=(!hasPrevious||digest!=previous)?1u:0u;previous=digest;hasPrevious=true;
  writer.offer(std::move(packet));
 }
public:
 void start(ID3D11Device* gpu,ID3D11DeviceContext* ctx,uint32_t w,uint32_t h,HANDLE output,const std::string& token,std::function<bool()> predicate){
  if(!gpu||!ctx||w<64||h<64||w>4096||h>2160||!predicate||!predicate())throw std::runtime_error("video capture scope");
  width=w;height=h;context=ctx;live=std::move(predicate);
  outWidth=std::min(w,MaxWidth);outHeight=std::max(1u,static_cast<uint32_t>(uint64_t(h)*outWidth/w));
  if(outHeight>MaxHeight){outHeight=MaxHeight;outWidth=std::max(1u,static_cast<uint32_t>(uint64_t(w)*outHeight/h));}
  D3D11_TEXTURE2D_DESC d{};d.Width=w;d.Height=h;d.MipLevels=1;d.ArraySize=1;d.Format=DXGI_FORMAT_B8G8R8A8_UNORM;d.SampleDesc.Count=1;d.Usage=D3D11_USAGE_STAGING;d.CPUAccessFlags=D3D11_CPU_ACCESS_READ;
  winrt::check_hresult(gpu->CreateTexture2D(&d,nullptr,staging.put()));writer.start(output,token,live);
 }
 void frame(ID3D11Texture2D* texture,uint64_t timestamp){
  if(!valid())throw std::runtime_error("video expired or disconnected");
  if(pending){flushPending();if(pending)return;}
  const auto now=std::chrono::steady_clock::now();
  if(!timestamp||timestamp<=lastTime||(last!=std::chrono::steady_clock::time_point::min()&&now-last<std::chrono::milliseconds(34))){++dropCount;return;}
  D3D11_TEXTURE2D_DESC d{};texture->GetDesc(&d);
  if(d.Width<width||d.Height<height||d.Format!=DXGI_FORMAT_B8G8R8A8_UNORM)throw std::runtime_error("video texture mismatch");
  D3D11_BOX box{0,0,0,width,height,1};context->CopySubresourceRegion(staging.get(),0,0,0,0,texture,0,&box);
  if(!valid())throw std::runtime_error("video revoked");context->Flush();pending=true;pendingTime=timestamp;lastTime=timestamp;last=now;
 }
 void stop() noexcept {writer.stop();pending=false;previous=0;hasPrevious=false;staging=nullptr;context=nullptr;}
};
}

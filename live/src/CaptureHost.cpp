// Windows.Graphics.Capture adapter. No network, disk image, microphone, or input APIs.
// Child process only after WPF explicit authorization. Real sampler NEVER called by self-tests.
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <d3d11.h>
#include <windows.graphics.directx.direct3d11.interop.h>
#include <shobjidl_core.h>
#include <shlobj.h>
#include <winrt/Windows.Foundation.h>
#include <winrt/Windows.Graphics.Capture.h>
#include <winrt/Windows.Graphics.DirectX.h>
#include <winrt/Windows.Graphics.DirectX.Direct3D11.h>
#include <atomic>
#include <chrono>
#include <mutex>
#include <iostream>
#include <string>
#include <thread>
#include <array>
#include "InstallPath.h"
#include "VideoStream.h"
#include <memory>
using namespace winrt;
using winrt::Windows::Foundation::IAsyncOperation; using winrt::Windows::Foundation::AsyncStatus;
using namespace winrt::Windows::Graphics;
using namespace winrt::Windows::Graphics::Capture;
using namespace winrt::Windows::Graphics::DirectX;
using namespace winrt::Windows::Graphics::DirectX::Direct3D11;
using MicrosoftApi=::Windows::Graphics::DirectX::Direct3D11::IDirect3DDxgiInterfaceAccess;
std::atomic<bool> revoked{false}; HANDLE coordinatorLifetime=nullptr;
bool coordinatorAlive(){return coordinatorLifetime!=nullptr&&WaitForSingleObject(coordinatorLifetime,0)==WAIT_TIMEOUT;}
// Signed installer/authenticated unique host binding is not implemented or authorized in this candidate.
bool productionTrustEstablished(){return false;}
constexpr UINT PickDone=WM_APP+1, InputClosed=WM_APP+2, Armed=WM_APP+3;
// The protocol requires changes <= frames in one coherent observation. A single
// lock-free word makes one completed frame (and any change) one publication.
class FrameCounters {
 std::atomic<uint64_t> packed{0};
 static_assert(std::atomic<uint64_t>::is_always_lock_free,"frame snapshot must not block");
public:
 struct Snapshot {uint32_t frames,changes;};
 static constexpr uint64_t pack(uint32_t frames,uint32_t changes) noexcept {return (uint64_t(frames)<<32)|uint64_t(changes);}
 static constexpr Snapshot unpack(uint64_t value) noexcept {return {static_cast<uint32_t>(value>>32),static_cast<uint32_t>(value)};}
 static bool advance(uint64_t before,bool different,uint64_t& after) noexcept {
  const auto old=unpack(before);
  if(old.changes>old.frames||old.frames==UINT32_MAX)return false;
  after=pack(old.frames+1,old.changes+(different?1u:0u));return true;
 }
 bool record(bool different) noexcept {
  auto before=packed.load(std::memory_order_relaxed);uint64_t after=0;
  do{if(!advance(before,different,after))return false;}
  while(!packed.compare_exchange_weak(before,after,std::memory_order_relaxed));
  return true;
 }
 Snapshot snapshot()const noexcept {return unpack(packed.load(std::memory_order_relaxed));}
};
struct Sampler {
 std::mutex mutex;
 com_ptr<ID3D11Device> gpu;
 com_ptr<ID3D11DeviceContext> ctx;
 com_ptr<ID3D11Texture2D> staging;
 IDirect3DDevice device{nullptr};
 GraphicsCaptureItem item{nullptr};
 GraphicsCaptureSession session{nullptr};
 Direct3D11CaptureFramePool pool{nullptr};
 event_token frameToken{},closedToken{};
 SizeInt32 expected{};
 std::atomic<bool> collecting{false}; bool pending=false;
 std::array<uint32_t,16> previous{};
 bool havePrevious=false;
 std::atomic<bool> failed{false},closing{false}; uint64_t absoluteDeadline=0; bool live()const{return !revoked&&coordinatorAlive()&&absoluteDeadline>GetTickCount64();}
 FrameCounters frameCounters; std::atomic<uint32_t> drops{0};
 HANDLE videoOutput=nullptr;std::string videoToken;std::unique_ptr<orca_video::WgcStream> video;
 std::chrono::steady_clock::time_point last=std::chrono::steady_clock::time_point::min();
 static bool valid(SizeInt32 v){return v.Width>=64&&v.Height>=64&&v.Width<=4096&&v.Height<=2160;}
 void start(GraphicsCaptureItem source){
  if(!live())throw hresult_error(E_ABORT);auto current=source.Size();if(current.Width!=expected.Width||current.Height!=expected.Height)throw hresult_error(E_INVALIDARG);if(!valid(expected))throw hresult_error(E_INVALIDARG);
  check_hresult(D3D11CreateDevice(nullptr,D3D_DRIVER_TYPE_HARDWARE,nullptr,D3D11_CREATE_DEVICE_BGRA_SUPPORT,nullptr,0,D3D11_SDK_VERSION,gpu.put(),nullptr,ctx.put()));
  auto dxgi=gpu.as<IDXGIDevice>();com_ptr<::IInspectable> inspect;
  check_hresult(CreateDirect3D11DeviceFromDXGIDevice(dxgi.get(),inspect.put()));device=inspect.as<IDirect3DDevice>();
  D3D11_TEXTURE2D_DESC desc{};desc.Width=4;desc.Height=4;desc.MipLevels=1;desc.ArraySize=1;desc.Format=DXGI_FORMAT_B8G8R8A8_UNORM;desc.SampleDesc.Count=1;desc.Usage=D3D11_USAGE_STAGING;desc.CPUAccessFlags=D3D11_CPU_ACCESS_READ;
  check_hresult(gpu->CreateTexture2D(&desc,nullptr,staging.put()));
  item=source;
  if(videoOutput){if(!live())throw hresult_error(E_ABORT);video=std::make_unique<orca_video::WgcStream>();video->start(gpu.get(),ctx.get(),static_cast<uint32_t>(expected.Width),static_cast<uint32_t>(expected.Height),videoOutput,videoToken,[this]{return live()&&!closing;});}
  pool=Direct3D11CaptureFramePool::CreateFreeThreaded(device,DirectXPixelFormat::B8G8R8A8UIntNormalized,2,expected);
  closedToken=item.Closed([this](auto&&,auto&&) noexcept {failed=true;});
  frameToken=pool.FrameArrived([this](auto const& sender,auto&&) noexcept {frame(sender);});
  session=pool.CreateCaptureSession(item);
  // Keep Windows sampler indicator. Do not request borderless sampler or microphone.
  session.IsCursorCaptureEnabled(false);
  if(!live())throw hresult_error(E_ABORT);collecting.store(true,std::memory_order_release);session.StartCapture();
 }
 void frame(Direct3D11CaptureFramePool const& sender) noexcept {
  if(closing||failed||!live()){failed=true;return;}
  std::unique_lock<std::mutex> lock(mutex,std::try_to_lock);if(!lock.owns_lock()){++drops;return;}
  if(closing||!collecting.load(std::memory_order_acquire)||!live()){failed=true;return;}
  try{
   auto f=sender.TryGetNextFrame(); if(!f)return;
   auto now=std::chrono::steady_clock::now();
   if(f.ContentSize().Width!=expected.Width||f.ContentSize().Height!=expected.Height){failed=true;return;}
   if(video){auto videoSrc=f.Surface().as<MicrosoftApi>();com_ptr<ID3D11Texture2D> frameTexture;check_hresult(videoSrc->GetInterface(__uuidof(ID3D11Texture2D),frameTexture.put_void()));const auto stamp=f.SystemRelativeTime().count();if(stamp>0)video->frame(frameTexture.get(),static_cast<uint64_t>(stamp));}
   // Keep one bounded sample in flight. Never wait for GPU readback.
   if(!live()){failed=true;return;} if(pending){
    D3D11_MAPPED_SUBRESOURCE m{};auto hr=ctx->Map(staging.get(),0,D3D11_MAP_READ,D3D11_MAP_FLAG_DO_NOT_WAIT,&m);
    if(hr==DXGI_ERROR_WAS_STILL_DRAWING){++drops;return;}
    check_hresult(hr);
    std::array<uint32_t,16> v{};for(unsigned y=0;y<4;++y){auto row=static_cast<uint8_t const*>(m.pData)+y*m.RowPitch;memcpy(v.data()+y*4,row,16);}
    ctx->Unmap(staging.get(),0);pending=false;
    if(!live()){SecureZeroMemory(v.data(),sizeof(v));failed=true;return;}const bool different=!havePrevious||previous!=v;
    previous=v;havePrevious=true;const bool counted=frameCounters.record(different);SecureZeroMemory(v.data(),sizeof(v));if(!counted){failed=true;return;}
   }
   // 34 ms period <= 30 samples per second. latest-frame, no history.
   if(last!=std::chrono::steady_clock::time_point::min()&&now-last<std::chrono::milliseconds(34)){++drops;return;}
   auto src=f.Surface().as<MicrosoftApi>();com_ptr<ID3D11Texture2D> texture;
   check_hresult(src->GetInterface(__uuidof(ID3D11Texture2D),texture.put_void()));
   D3D11_TEXTURE2D_DESC d{};texture->GetDesc(&d);if(d.Width<(UINT)expected.Width||d.Height<(UINT)expected.Height||d.Format!=DXGI_FORMAT_B8G8R8A8_UNORM){failed=true;return;}
   for(UINT y=0;y<4;++y)for(UINT x=0;x<4;++x){UINT sx=(2*x+1)*expected.Width/8,sy=(2*y+1)*expected.Height/8;D3D11_BOX box{sx,sy,0,sx+1,sy+1,1};ctx->CopySubresourceRegion(staging.get(),0,x,y,0,texture.get(),0,&box);}
   if(!live()){failed=true;return;}ctx->Flush();pending=true;last=now;
  }catch(...){failed=true;}
 }
 void stop() noexcept {
  revoked=true;closing=true;
  try{if(pool)pool.FrameArrived(frameToken);if(item)item.Closed(closedToken);if(session)session.Close();if(pool)pool.Close();}catch(...){}
  std::lock_guard<std::mutex> lock(mutex);collecting.store(false,std::memory_order_release);pending=false;SecureZeroMemory(previous.data(),sizeof(previous));
  if(video){video->stop();video.reset();}
  session=nullptr;pool=nullptr;item=nullptr;staging=nullptr;ctx=nullptr;gpu=nullptr;device=nullptr;
 }
};
std::atomic<HWND> wnd{nullptr}; std::string generation; IAsyncOperation<GraphicsCaptureItem> picker{nullptr}; Sampler sampler;
uint64_t deadline=0;
bool active=false; bool selected=false; bool done=false; GraphicsCaptureItem chosen{nullptr}; std::atomic<bool> armReady{false}; uint32_t seq=0;
void emitEvent(char const* state){if(done||((revoked||!coordinatorAlive())&&(std::string(state)=="active"||std::string(state)=="sample"||std::string(state)=="selected"||std::string(state)=="picking")))return;const auto counts=sampler.frameCounters.snapshot();std::cout<<"orca.capture/1\t"<<generation<<"\t"<<(++seq)<<"\t"<<state<<"\t"<<((active||selected)?sampler.expected.Width:0)<<"\t"<<((active||selected)?sampler.expected.Height:0)<<"\t"<<counts.frames<<"\t"<<counts.changes<<"\t"<<sampler.drops<<"\n"<<std::flush;}
void finish(char const* state){if(done)return;sampler.stop();active=false;selected=false;emitEvent(state);done=true;try{if(picker)picker.Cancel();}catch(...){}PostQuitMessage(0);}
LRESULT CALLBACK proc(HWND h,UINT m,WPARAM w,LPARAM l){
 switch(m){
 case WM_CLOSE:case InputClosed:finish("stopped");return 0;
 case WM_KEYDOWN:if(w==VK_ESCAPE){finish("stopped");return 0;}break;
 case PickDone:
  try{
   if(done)return 0;if(revoked||!coordinatorAlive()){finish("failed");return 0;}if(GetTickCount64()>=deadline){finish("expired");return 0;}
   auto item=picker.GetResults();if(!item){finish("stopped");return 0;}
   auto size=item.Size();if(!Sampler::valid(size)){finish("failed");return 0;}chosen=item;sampler.expected=size;selected=true;emitEvent("selected");
   // The picker has completed but capture is NOT started. Await exact private coordinator ARM.
   ShowWindow(h,SW_HIDE);
  }catch(...){finish("failed");}return 0;
 case Armed:
  try{if(done||revoked||!coordinatorAlive()||!selected||active||!armReady||GetTickCount64()>=deadline){finish("failed");return 0;}sampler.start(chosen);active=true;emitEvent("active");}
  catch(...){finish("failed");}return 0;
 case WM_TIMER:
  if(GetTickCount64()>=deadline){finish("expired");return 0;}
  if(sampler.failed){finish("failed");return 0;}
  if(active)emitEvent("sample");return 0;
 }
 return DefWindowProcW(h,m,w,l);
}
bool trustedInstallPath(){
 PWSTR pf=nullptr;if(FAILED(SHGetKnownFolderPath(FOLDERID_ProgramFiles,0,nullptr,&pf)))return false;
 std::wstring base(pf);CoTaskMemFree(pf);
 std::array<wchar_t,32768> actual{};DWORD n=GetModuleFileNameW(nullptr,actual.data(),static_cast<DWORD>(actual.size()));
 return n&&n<actual.size()&&orca_install::allowed(base,std::wstring(actual.data(),n));
}
bool ownedLifetime(){
 BOOL assigned=FALSE;JOBOBJECT_EXTENDED_LIMIT_INFORMATION info{};
 return IsProcessInJob(GetCurrentProcess(),nullptr,&assigned)&&assigned&&QueryInformationJobObject(nullptr,JobObjectExtendedLimitInformation,&info,sizeof(info),nullptr)&&(info.BasicLimitInformation.LimitFlags&JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE)!=0;
}
int main(int argc,char**argv){
 // No code path from this command performs a sampler. Tests invoke only this option.
 if(argc==2&&std::string(argv[1])=="--self-test"){if(!Sampler::valid({1920,1080})||Sampler::valid({8192,8192})||Sampler::valid({0,0}))return 2;std::cout<<"bounds-self-test-ok\n";return 0;}
 if(argc==2&&std::string(argv[1])=="--path-self-test"){if(!orca_install::selfTest())return 2;std::cout<<"path-policy: 4 valid, 16 invalid passed\n";return 0;}
 if(argc==2&&std::string(argv[1])=="--policy-check"){std::cout<<(trustedInstallPath()?"installed":"denied")<<"\n";return trustedInstallPath()?0:4;}
 if(argc==2&&std::string(argv[1])=="--trust-self-test"){std::cout<<"production signing and authenticated host gate closed\n";return productionTrustEstablished()?2:0;}
 if(argc!=5||(std::string(argv[1])!="--pick"&&std::string(argv[1])!="--pick-video")||!productionTrustEstablished()||!trustedInstallPath()||!ownedLifetime())return 2;
 const bool videoMode=std::string(argv[1])=="--pick-video";
 generation=argv[2];if(generation.size()!=32||generation.find_first_not_of("0123456789abcdef")!=std::string::npos)return 2;
 if(videoMode){HANDLE out=GetStdHandle(STD_ERROR_HANDLE);if(!out||out==INVALID_HANDLE_VALUE||GetFileType(out)!=FILE_TYPE_PIPE)return 2;sampler.videoOutput=out;sampler.videoToken=generation;}
 try{
  // Same original absolute Windows uptime deadline as the parent. No lease extension on picker/start.
  std::string expiry=argv[3];if(expiry.empty()||expiry.size()>18||expiry.find_first_not_of("0123456789")!=std::string::npos)return 2;
  std::string guard=argv[4];if(guard.empty()||guard.size()>20||guard.find_first_not_of("0123456789")!=std::string::npos)return 2;auto h=std::stoull(guard);if(!h||h>UINTPTR_MAX)return 2;coordinatorLifetime=reinterpret_cast<HANDLE>(static_cast<uintptr_t>(h));if(!coordinatorAlive())return 2;deadline=std::stoull(expiry);uint64_t t=GetTickCount64();if(deadline<=t||deadline-t>60000)return 2;sampler.absoluteDeadline=deadline;
  // Independent child watchdog: even if the UI, COM or GPU blocks, this owned ephemeral process stops.
  std::thread([](){for(;;){auto n=GetTickCount64();if(revoked||n>=deadline){revoked=true;TerminateProcess(GetCurrentProcess(),23);return;}DWORD wait=WaitForSingleObject(coordinatorLifetime,static_cast<DWORD>((deadline-n)>30?30:(deadline-n)));if(wait!=WAIT_TIMEOUT){revoked=true;TerminateProcess(GetCurrentProcess(),24);return;}}}).detach();
  // Inherited private pipe must prove parent is live and sent the explicit start before any HWND/picker/capture.
  std::string start;char c;while(start.size()<128&&std::cin.get(c)&&c!='\n')start.push_back(c);
  if(!start.empty()&&start.back()=='\r')start.pop_back();
  if(start!="START\t"+generation+"\t"+expiry||!std::cin||revoked||!coordinatorAlive()||GetTickCount64()>=deadline)return 2;
  std::thread([expiry](){
   std::string command;char extra;while(command.size()<128&&std::cin.get(extra)&&extra!='\n')command.push_back(extra);
   if(!command.empty()&&command.back()=='\r')command.pop_back();
   if(!std::cin||command!="ARM\t"+generation+"\t"+expiry||revoked||!coordinatorAlive()||GetTickCount64()>=deadline){revoked=true;TerminateProcess(GetCurrentProcess(),24);return;}
   armReady=true;HWND h=wnd;if(!h||!PostMessageW(h,Armed,0,0)){revoked=true;TerminateProcess(GetCurrentProcess(),24);return;}
   // EOF or any additional bytes revoke immediately, independently of dispatcher/UI.
   std::cin.get(extra);revoked=true;TerminateProcess(GetCurrentProcess(),24);
  }).detach();
  init_apartment(apartment_type::single_threaded);
  // Match configured process lifetime. Main thread owns the picker; EOF or parent exit cancels session.
  if(!GraphicsCaptureSession::IsSupported()){emitEvent("failed");return 3;}
  WNDCLASSW wc{};wc.lpfnWndProc=proc;wc.hInstance=GetModuleHandleW(nullptr);wc.lpszClassName=L"OrcaLiveCapturePicker";RegisterClassW(&wc);
  wnd=CreateWindowExW(WS_EX_TOOLWINDOW,wc.lpszClassName,L"Orca Live - Windows sampler selection",WS_OVERLAPPED|WS_CAPTION|WS_SYSMENU,CW_USEDEFAULT,CW_USEDEFAULT,420,100,nullptr,nullptr,wc.hInstance,nullptr);if(!wnd)throw hresult_error(E_FAIL);
  ShowWindow(wnd,SW_SHOW);DWORD affinity=0;if(!SetWindowDisplayAffinity(wnd,0x11)||!GetWindowDisplayAffinity(wnd,&affinity)||affinity!=0x11)throw hresult_error(E_FAIL);
  if(GetTickCount64()>=deadline)return 2;
  emitEvent("picking");
  auto p=GraphicsCapturePicker();auto hwndInit=p.as<IInitializeWithWindow>();check_hresult(hwndInit->Initialize(wnd));picker=p.PickSingleItemAsync();
  picker.Completed([](auto&&,AsyncStatus) noexcept {PostMessageW(wnd,PickDone,0,0);});
  if(!SetTimer(wnd,1,250,nullptr))throw hresult_error(E_FAIL);
  MSG msg{};while(GetMessageW(&msg,nullptr,0,0)>0){TranslateMessage(&msg);DispatchMessageW(&msg);}
  if(!done)finish("failed");DestroyWindow(wnd);return 0;
 }catch(...){emitEvent("failed");return 3;}
}


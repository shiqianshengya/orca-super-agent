// Review-only: captures ONLY a HWND created by this process on its own
// non-input private desktop. Never accepts a target HWND, monitor, or source.
// Uses exact production WgcStream transport, not generated fake frame packets.
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <d3d11.h>
#include <windows.graphics.capture.interop.h>
#include <windows.graphics.directx.direct3d11.interop.h>
#include <winrt/Windows.Foundation.h>
#include <winrt/Windows.Graphics.Capture.h>
#include <winrt/Windows.Graphics.DirectX.h>
#include <winrt/Windows.Graphics.DirectX.Direct3D11.h>
#include <atomic>
#include <iostream>
#include <mutex>
#include <string>
#include "../src/VideoStream.h"
using namespace winrt;
using namespace winrt::Windows::Graphics::Capture;
using namespace winrt::Windows::Graphics::DirectX;
using namespace winrt::Windows::Graphics::DirectX::Direct3D11;
using MicrosoftApi=::Windows::Graphics::DirectX::Direct3D11::IDirect3DDxgiInterfaceAccess;
static std::atomic<unsigned> paints{0};
static unsigned phase=0;
LRESULT CALLBACK ToyProc(HWND hwnd,UINT msg,WPARAM wp,LPARAM lp){
 if(msg==WM_TIMER){++phase;InvalidateRect(hwnd,nullptr,FALSE);UpdateWindow(hwnd);return 0;}
 if(msg==WM_PAINT){PAINTSTRUCT ps{};HDC dc=BeginPaint(hwnd,&ps);RECT rect{};GetClientRect(hwnd,&rect);
  const COLORREF colors[]={RGB(190,32,20),RGB(12,170,63),RGB(40,55,222),RGB(230,180,15)};
  HBRUSH brush=CreateSolidBrush(colors[phase%4]);FillRect(dc,&rect,brush);DeleteObject(brush);
  RECT stripe=rect;stripe.right=rect.right/3;brush=CreateSolidBrush(colors[(phase+1)%4]);FillRect(dc,&stripe,brush);DeleteObject(brush);
  EndPaint(hwnd,&ps);++paints;return 0;}
 return DefWindowProcW(hwnd,msg,wp,lp);
}
int main(int argc,char**){
 if(argc!=1)return 2;
 const HDESK original=GetThreadDesktop(GetCurrentThreadId());
#ifdef ORCA_REVIEW_INTERACTIVE_TOY
 // Explicit owner-approved review build only. Never exported by product.
 // Verify current thread is already on the input desktop; never switch it.
 const char* modeLabel="interactive-own-toy-wgc";
 HDESK input=OpenInputDesktop(0,FALSE,DESKTOP_READOBJECTS);
 if(!input){std::cout<<"interactive desktop access denied "<<GetLastError()<<"\n";return 3;}
 wchar_t currentName[128]={},inputName[128]={};DWORD a=0,b=0;
 bool same=GetUserObjectInformationW(original,UOI_NAME,currentName,sizeof(currentName),&a)&&
            GetUserObjectInformationW(input,UOI_NAME,inputName,sizeof(inputName),&b)&&std::wstring(currentName)==inputName;
 CloseDesktop(input);if(!same){std::cout<<"not the current input desktop; no test window created\n";return 3;}
 const std::wstring name=currentName;
#else
 const char* modeLabel="private-wgc";
 const std::wstring name=L"OrcaLiveWgcReview-"+std::to_wstring(GetCurrentProcessId());
 HDESK desktop=CreateDesktopW(name.c_str(),nullptr,nullptr,0,DESKTOP_CREATEWINDOW|DESKTOP_READOBJECTS|DESKTOP_WRITEOBJECTS|DESKTOP_ENUMERATE|DESKTOP_HOOKCONTROL,nullptr);
 if(!desktop){std::cout<<"private-desktop CreateDesktop error "<<GetLastError()<<"\n";return 3;}
 if(!SetThreadDesktop(desktop)){std::cout<<"private-desktop SetThreadDesktop error "<<GetLastError()<<"\n";CloseDesktop(desktop);return 3;}
#endif
 HWND window=nullptr;int result=4;const char* stage="init-apartment";
 try{
  init_apartment(apartment_type::single_threaded);
  stage="register-window";WNDCLASSEXW wc{};wc.cbSize=sizeof(wc);wc.lpfnWndProc=ToyProc;wc.hInstance=GetModuleHandleW(nullptr);wc.lpszClassName=L"OrcaLiveWgcToyOnly";
  if(!RegisterClassExW(&wc))throw hresult_error(HRESULT_FROM_WIN32(GetLastError()));
  stage="create-own-window";window=CreateWindowExW(WS_EX_NOACTIVATE|WS_EX_TOOLWINDOW,wc.lpszClassName,L"OrcaLive own toy - review closes automatically",WS_OVERLAPPEDWINDOW,80,80,320,220,nullptr,nullptr,wc.hInstance,nullptr);
  if(!window)throw hresult_error(HRESULT_FROM_WIN32(GetLastError()));
  stage="validate-own-private-window";DWORD pid=0;const DWORD tid=GetWindowThreadProcessId(window,&pid);
  wchar_t desktopName[128]={};DWORD needed=0;
  if(pid!=GetCurrentProcessId()||tid!=GetCurrentThreadId()||
    !GetUserObjectInformationW(GetThreadDesktop(tid),UOI_NAME,desktopName,sizeof(desktopName),&needed)||std::wstring(desktopName)!=name)throw hresult_error(E_ACCESSDENIED);
  ShowWindow(window,SW_SHOWNOACTIVATE);UpdateWindow(window);if(GetForegroundWindow()==window)throw hresult_error(E_ACCESSDENIED);SetTimer(window,1,40,nullptr);
  stage="CreateForWindow";auto interop=get_activation_factory<GraphicsCaptureItem,::IGraphicsCaptureItemInterop>();
  GraphicsCaptureItem item{nullptr};check_hresult(interop->CreateForWindow(window,guid_of<GraphicsCaptureItem>(),put_abi(item)));
  stage="item-size";auto size=item.Size();RECT ownRect{};GetWindowRect(window,&ownRect);std::cout<<modeLabel<<" capturedItemSize="<<size.Width<<"x"<<size.Height<<" toyRect="<<(ownRect.right-ownRect.left)<<"x"<<(ownRect.bottom-ownRect.top)<<" visible="<<IsWindowVisible(window)<<"\n";
  stage="D3D11CreateDevice";com_ptr<ID3D11Device> gpu;com_ptr<ID3D11DeviceContext> ctx;
  check_hresult(D3D11CreateDevice(nullptr,D3D_DRIVER_TYPE_HARDWARE,nullptr,D3D11_CREATE_DEVICE_BGRA_SUPPORT,nullptr,0,D3D11_SDK_VERSION,gpu.put(),nullptr,ctx.put()));
  stage="CreateDirect3D11Device";auto dxgi=gpu.as<IDXGIDevice>();com_ptr<::IInspectable> inspect;check_hresult(CreateDirect3D11DeviceFromDXGIDevice(dxgi.get(),inspect.put()));
  auto device=inspect.as<IDirect3DDevice>();stage="FramePool";auto pool=Direct3D11CaptureFramePool::CreateFreeThreaded(device,DirectXPixelFormat::B8G8R8A8UIntNormalized,2,size);
  stage="CreateCaptureSession";auto session=pool.CreateCaptureSession(item);session.IsCursorCaptureEnabled(false);
  std::atomic<bool> alive{true},failed{false};std::atomic<unsigned> arrived{0};std::mutex gate;
  const uint64_t stopAt=GetTickCount64()+5500;
  stage="video-stream-start";orca_video::WgcStream stream;stream.start(gpu.get(),ctx.get(),static_cast<uint32_t>(size.Width),static_cast<uint32_t>(size.Height),GetStdHandle(STD_ERROR_HANDLE),"0123456789abcdef0123456789abcdef",[&]{return alive&&!failed&&GetTickCount64()<stopAt;});
  auto event=pool.FrameArrived([&](auto const& sender,auto&&) noexcept {
   if(!alive||failed)return;std::unique_lock<std::mutex> lock(gate,std::try_to_lock);if(!lock.owns_lock()||!alive||failed)return;
   try{auto frame=sender.TryGetNextFrame();if(!frame)return;if(frame.ContentSize().Width!=size.Width||frame.ContentSize().Height!=size.Height){failed=true;return;}
    auto surf=frame.Surface().as<MicrosoftApi>();com_ptr<ID3D11Texture2D> tex;check_hresult(surf->GetInterface(__uuidof(ID3D11Texture2D),tex.put_void()));
    auto stamp=frame.SystemRelativeTime().count();if(stamp>0){++arrived;stream.frame(tex.get(),static_cast<uint64_t>(stamp));}
   }catch(...){failed=true;}
  });
  stage="StartCapture";session.StartCapture();stage="frame-delivery";
  while(GetTickCount64()<stopAt&&!failed){MSG msg{};while(PeekMessageW(&msg,nullptr,0,0,PM_REMOVE)){TranslateMessage(&msg);DispatchMessageW(&msg);}Sleep(8);}
  alive=false;pool.FrameArrived(event);session.Close();pool.Close();{std::lock_guard<std::mutex> lock(gate);stream.stop();}
  KillTimer(window,1);std::cout<<modeLabel<<" own-window actualFrameArrivals="<<arrived.load()<<" toyPaints="<<paints.load()<<" failure="<<failed.load()<<"\n";
  result=(!failed&&arrived.load()>=3&&paints.load()>3)?0:5;
 }catch(hresult_error const& ex){std::cout<<modeLabel<<" stage "<<stage<<" HRESULT 0x"<<std::hex<<static_cast<uint32_t>(ex.code().value)<<" toyPaints="<<std::dec<<paints.load()<<"\n";result=6;}
 catch(std::exception const&){std::cout<<modeLabel<<" native failure stage "<<stage<<" toyPaints="<<paints.load()<<"\n";result=6;}
 if(window)DestroyWindow(window);
 // Never switch the input desktop. Process exit closes any remaining private handles.
 #ifndef ORCA_REVIEW_INTERACTIVE_TOY
 SetThreadDesktop(original);CloseDesktop(desktop);
 #endif
 return result;
}

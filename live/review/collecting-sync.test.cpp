// Supplemental C++ synchronization test only. Does not invoke the product entry,
// WGC, picker, screen, GPU, or any real worker. Includes exact production type.
#define main capturehost_noninvoked_product_entry
#include "../src/CaptureHost.cpp"
#undef main
#include <type_traits>
static_assert(std::is_same_v<decltype(Sampler::collecting),std::atomic<bool>>,
              "Sampler::collecting must publish initialized state atomically");

int main(){
 Sampler s; // All WinRT capture/device/session handles remain null.
 constexpr int iterations=1000;
 const auto until=std::chrono::steady_clock::now()+std::chrono::seconds(5);
 std::atomic<bool> failed{false};
 auto wait=[&](bool value){
  while(s.collecting.load(std::memory_order_acquire)!=value){
   if(failed.load()||std::chrono::steady_clock::now()>=until){failed=true;return false;}
   std::this_thread::yield();
  }
  return !failed.load();
 };
 std::thread reader([&]{
  for(int i=1;i<=iterations;++i){
   if(!wait(true))return;
   // Same mutex and acquire observation used by frame(); no native callbacks.
   std::lock_guard<std::mutex> lock(s.mutex);
   if(s.expected.Width!=i||s.expected.Height!=i+1){failed=true;return;}
   s.collecting.store(false,std::memory_order_release);
  }
 });
 for(int i=1;i<=iterations;++i){
  if(!wait(false))break;
  s.expected={i,i+1};
  s.collecting.store(true,std::memory_order_release);
 }
 const bool completed=wait(false);reader.join();
 if(!completed||failed.load())return 1;
 // Exact production stop() on a never-started instance; all native handles null.
 s.collecting.store(true,std::memory_order_release);
 s.stop();
 if(s.collecting.load(std::memory_order_acquire)||!s.closing.load()||s.pending)return 2;
 std::cout<<"atomic publication and no-handle stop: "<<iterations<<" synthetic handoffs; no capture invoked\n";
 return 0;
}

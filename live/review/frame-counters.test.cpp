// Actual old/new C++ sampler counter supplemental test. Never calls product entry,
// WinRT, WGC, screen, picker, GPU, external provider or device APIs.
#define main capturehost_noninvoked_product_entry
#include "../src/CaptureHost.cpp"
#undef main
#ifdef BASELINE_MIXED_COUNTERS
int main(){
 Sampler s;
 std::atomic<bool> changedWritten{false},allowCount{false};
 std::thread producer([&]{++s.changed;changedWritten=true;while(!allowCount.load())std::this_thread::yield();++s.count;});
 while(!changedWritten.load())std::this_thread::yield();
 // Same ordered reads as the old emitEvent, between the actual two counter updates.
 const uint32_t frames=s.count.load(),changes=s.changed.load();
 allowCount=true;producer.join();
 std::cout<<"baseline deterministic interleave frames="<<frames<<" changes="<<changes<<" final="<<s.count.load()<<","<<s.changed.load()<<" (no WGC)\n";
 return changes<=frames?0:1;
}
#else
int main(){
 Sampler s;auto initial=s.frameCounters.snapshot();if(initial.frames||initial.changes)return 1;
 constexpr uint32_t iterations=10000;
 std::atomic<bool> failed{false},writersDone{false},readerObserved{false};
 const auto until=std::chrono::steady_clock::now()+std::chrono::seconds(5);
 std::thread reader([&]{
  uint32_t frames=0,changes=0;
  while(!writersDone.load()){
   const auto snap=s.frameCounters.snapshot();
   if(snap.changes>snap.frames||snap.frames<frames||snap.changes<changes){failed=true;return;}
   frames=snap.frames;changes=snap.changes;if(frames>0)readerObserved=true;
   std::this_thread::yield();
  }
 });
 // Actual packed-CAS method exercised from two writers to prove no lost increments,
 // stronger than the existing production one-writer frame mutex assumption.
 std::thread first([&]{for(uint32_t i=0;i<iterations;++i){if(!s.frameCounters.record(true)){failed=true;return;}
  if(i==0){while(!readerObserved.load()){if(failed.load()||std::chrono::steady_clock::now()>=until){failed=true;return;}std::this_thread::yield();}}
 }});
 std::thread second([&]{for(uint32_t i=0;i<iterations;++i)if(!s.frameCounters.record(false)){failed=true;return;}});
 first.join();second.join();writersDone=true;reader.join();
 const auto final=s.frameCounters.snapshot();if(failed.load()||!readerObserved.load()||final.frames!=2*iterations||final.changes!=iterations)return 2;
 uint64_t next=0;
 const auto max=UINT32_MAX;
 // Exact pure transition used by production CAS: no wrapping, no invalid ratio.
 if(!FrameCounters::advance(FrameCounters::pack(max-1,max-1),true,next)||next!=FrameCounters::pack(max,max))return 3;
 if(FrameCounters::advance(next,true,next)||FrameCounters::advance(next,false,next))return 4;
 if(!FrameCounters::advance(FrameCounters::pack(max-1,3),false,next)||next!=FrameCounters::pack(max,3))return 5;
 if(FrameCounters::advance(FrameCounters::pack(1,2),false,next))return 6;
 std::cout<<"coherent frames="<<final.frames<<" changes="<<final.changes<<" monotonic concurrent snapshots; overflow and invalid-state refusal; no WGC\n";
 return 0;
}
#endif

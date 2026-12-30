#pragma once
#include <windows.h>
#include <string>
#include <array>
// Pure lexical validation: accepts only unambiguous local DOS-drive paths.
// Native production additionally requires protected installation and a parent-owned Job.
// No filesystem lookup or path traversal is performed by this helper.
namespace orca_install {
 constexpr wchar_t separator=static_cast<wchar_t>(0x5c);
 inline bool absolute(std::wstring input,std::wstring& result,bool directory){
  result.clear();
  if(input.size()<3||input.size()>32766)return false;
  wchar_t d=input[0];if(!((d>=L'A'&&d<=L'Z')||(d>=L'a'&&d<=L'z'))||input[1]!=L':')return false;
  for(auto& c:input)if(c==L'/')c=separator;
  if(input[2]!=separator)return false;
  if(directory&&input.size()>3&&input.back()==separator)input.pop_back();
  if(input.size()<4||input.back()==separator)return false;
  size_t start=3;
  for(size_t i=3;i<=input.size();++i){
   if(i==input.size()||input[i]==separator){
    if(i==start)return false;
    auto part=input.substr(start,i-start);
    if(part==L"."||part==L".."||part.back()==L'.'||part.back()==L' '||part.front()==L' ')return false;
    for(auto c:part)if(c<32||c==L':'||c==L'<'||c==L'>'||c==L'|'||c==L'"'||c==L'?'||c==L'*')return false;
    start=i+1;
   }
  }
  result=std::move(input);return true;
 }
 inline std::wstring join(std::wstring const& first,std::wstring const& segment){return first+separator+segment;}
 inline bool allowed(std::wstring const& programFiles,std::wstring const& executable){
  std::wstring base,actual;
  if(!absolute(programFiles,base,true)||!absolute(executable,actual,false))return false;
  auto expected=join(join(join(base,L"OrcaLive"),L"bin"),L"CaptureHost.exe");
  return CompareStringOrdinal(expected.c_str(),static_cast<int>(expected.size()),actual.c_str(),static_cast<int>(actual.size()),TRUE)==CSTR_EQUAL;
 }
 inline bool selfTest(){
  const auto good=L"C:/Program Files/OrcaLive/bin/CaptureHost.exe";
  if(!allowed(L"C:/Program Files",good)||!allowed(L"C:/Program Files/",good)||
     !allowed(L"c:/PROGRAM FILES",L"C:/PROGRAM files/ORCALIVE/BIN/capturehost.EXE")||
     !allowed(L"E:/Application Directory",L"E:/Application Directory/OrcaLive/bin/CaptureHost.exe"))return false;
  const std::array<std::wstring,13> bad{
   L"D:/OrcaLive/bin/CaptureHost.exe",L"C:/Program Files X/OrcaLive/bin/CaptureHost.exe",
   L"C:/Program Files/OrcaLive-Evil/bin/CaptureHost.exe",L"C:/Program Files/OrcaLive/bin/../bin/CaptureHost.exe",
   L"C:/Program Files/OrcaLive/bin/./CaptureHost.exe",L"C:/Program Files/OrcaLive/bin/CaptureHost.exe:evil",
   L"C:/Program Files/OrcaLive/bin/CaptureHost.exe.",L"C:/Program Files/OrcaLive/bin/CaptureHost.exe ",
   L"C:Program Files/OrcaLive/bin/CaptureHost.exe",L"OrcaLive/bin/CaptureHost.exe",
   L"C:/Program Files//OrcaLive/bin/CaptureHost.exe",L"//?/C:/Program Files/OrcaLive/bin/CaptureHost.exe",
   L"C:/Program Files/OrcaLive/bin\bCaptureHost.exe"
  };
  for(auto const& value:bad)if(allowed(L"C:/Program Files",value))return false;
  return !allowed(L"C:Program Files",good)&&!allowed(L"//server/Program Files",good)&&!allowed(L"C:/Program Files/../Program Files",good);
 }
}


{
  "targets": [
    {
      "target_name": "link",
      "sources": ["link.cc"],
      "include_dirs": [
        "vendor/link/include",
        "vendor/link/modules/asio-standalone/asio/include"
      ],
      "defines": ["ASIO_STANDALONE=1", "NAPI_VERSION=8"],
      "cflags!": ["-fno-exceptions", "-fno-rtti"],
      "cflags_cc!": ["-fno-exceptions", "-fno-rtti", "-std=gnu++17", "-std=gnu++20"],
      "cflags_cc": ["-std=c++17", "-fexceptions"],
      "conditions": [
        ["OS=='linux'", {
          "defines": ["LINK_PLATFORM_UNIX=1", "LINK_PLATFORM_LINUX=1"],
          "libraries": ["-latomic", "-lpthread"]
        }],
        ["OS=='mac'", {
          "defines": ["LINK_PLATFORM_UNIX=1", "LINK_PLATFORM_MACOSX=1"],
          "xcode_settings": {
            "GCC_ENABLE_CPP_EXCEPTIONS": "YES",
            "GCC_ENABLE_CPP_RTTI": "YES",
            "CLANG_CXX_LANGUAGE_STANDARD": "c++17",
            "CLANG_CXX_LIBRARY": "libc++",
            "MACOSX_DEPLOYMENT_TARGET": "11.0"
          }
        }],
        ["OS=='win'", {
          "defines": ["LINK_PLATFORM_WINDOWS=1", "INCL_EXTRA_HTON_FUNCTIONS=1", "_WIN32_WINNT=0x0601"],
          "msvs_settings": {
            "VCCLCompilerTool": { "ExceptionHandling": 1, "AdditionalOptions": ["/std:c++17"] }
          },
          "libraries": ["ws2_32.lib", "iphlpapi.lib", "winmm.lib"]
        }]
      ]
    }
  ]
}

cmake_minimum_required(VERSION 3.20)
project(devnex_native LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_MSVC_RUNTIME_LIBRARY "MultiThreaded$<$<CONFIG:Debug>:Debug>")

add_library(${PROJECT_NAME} SHARED
  src/addon.cpp
  src/mysql_codec.cpp
  src/pg_codec.cpp
  src/http_parser.cpp
  src/ws_codec.cpp
  src/credentials.cpp
  ${CMAKE_JS_SRC})

set_target_properties(${PROJECT_NAME} PROPERTIES PREFIX "" SUFFIX ".node")
target_include_directories(${PROJECT_NAME} PRIVATE ${CMAKE_JS_INC} ${NODE_ADDON_API_DIR})
target_link_libraries(${PROJECT_NAME} PRIVATE ${CMAKE_JS_LIB})
target_compile_definitions(${PROJECT_NAME} PRIVATE NAPI_VERSION=8 NAPI_CPP_EXCEPTIONS)

if(MSVC)
  target_compile_options(${PROJECT_NAME} PRIVATE /W4 /EHsc /guard:cf)
  target_link_options(${PROJECT_NAME} PRIVATE /guard:cf)
  if(CMAKE_JS_NODELIB_DEF AND CMAKE_JS_NODELIB_TARGET)
    execute_process(COMMAND ${CMAKE_AR} /def:${CMAKE_JS_NODELIB_DEF} /out:${CMAKE_JS_NODELIB_TARGET} ${CMAKE_STATIC_LINKER_FLAGS})
  endif()
  target_link_libraries(${PROJECT_NAME} PRIVATE Advapi32)
else()
  target_compile_options(${PROJECT_NAME} PRIVATE -Wall -Wextra -fstack-protector-strong)
endif()

cmake_minimum_required(VERSION 3.18)

project(chiru_mp4v2_remux LANGUAGES C CXX)

if(NOT DEFINED MP4V2_SOURCE_DIR OR
   NOT EXISTS "${MP4V2_SOURCE_DIR}/CMakeLists.txt")
    message(FATAL_ERROR "MP4V2_SOURCE_DIR must point to the MP4v2 2.1.3 source tree")
endif()

set(BUILD_SHARED OFF CACHE BOOL "Build MP4v2 statically" FORCE)
set(BUILD_UTILS OFF CACHE BOOL "Do not build unused MP4v2 command-line tools" FORCE)

add_subdirectory("${MP4V2_SOURCE_DIR}" "${CMAKE_BINARY_DIR}/mp4v2")

add_executable(chiru-mp4-remux main.cpp)
target_link_libraries(chiru-mp4-remux PRIVATE mp4v2)
target_compile_features(chiru-mp4-remux PRIVATE cxx_std_11)
target_compile_options(chiru-mp4-remux PRIVATE
    -O2
    -ffunction-sections
    -fdata-sections
    -Wall
    -Wextra
)

if(ANDROID)
    target_link_options(chiru-mp4-remux PRIVATE -Wl,--gc-sections)
endif()

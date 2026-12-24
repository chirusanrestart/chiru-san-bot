cmake_minimum_required(VERSION 3.22.1)
project(chiru_media_vulkan LANGUAGES CXX)

if(NOT ANDROID)
    message(FATAL_ERROR "The Chiru Vulkan helper is built for Android targets only.")
endif()
if(NOT EXISTS "${CMAKE_CURRENT_SOURCE_DIR}/resize_spv.h")
    message(FATAL_ERROR "resize_spv.h is missing. Compile resize.comp and embed SPIR-V first.")
endif()

find_library(VULKAN_LIBRARY vulkan)
if(NOT VULKAN_LIBRARY)
    message(FATAL_ERROR "Android NDK Vulkan loader library was not found.")
endif()

add_executable(chiru-media-vulkan main.cpp)
target_compile_features(chiru-media-vulkan PRIVATE cxx_std_17)
target_compile_options(chiru-media-vulkan PRIVATE -Wall -Wextra -Werror=return-type)
target_link_libraries(chiru-media-vulkan PRIVATE "${VULKAN_LIBRARY}")

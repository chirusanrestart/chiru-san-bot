#include <vulkan/vulkan.h>
#include "resize_spv.h"
#include <cerrno>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <iostream>
#include <limits>
#include <string>
#include <vector>

namespace {
constexpr std::uint32_t kTargetSize = 512;
constexpr std::uint64_t kMaximumPixels = 16ull * 1024ull * 1024ull;
constexpr std::uint32_t kMaximumBatchFrames = 32;
constexpr std::uint64_t kMaximumBatchInputBytes = 32ull * 1024ull * 1024ull;
constexpr VkDeviceSize kOutputBytes = static_cast<VkDeviceSize>(kTargetSize) * kTargetSize * 4;

struct BufferResource {
    VkBuffer buffer = VK_NULL_HANDLE;
    VkDeviceMemory memory = VK_NULL_HANDLE;
    void* mapped = nullptr;
};

struct ResizeParameters {
    std::uint32_t sourceWidth;
    std::uint32_t sourceHeight;
    std::uint32_t contentWidth;
    std::uint32_t contentHeight;
    std::uint32_t offsetX;
    std::uint32_t offsetY;
};

const char* resultName(VkResult result) {
    switch (result) {
        case VK_SUCCESS: return "VK_SUCCESS";
        case VK_ERROR_OUT_OF_HOST_MEMORY: return "VK_ERROR_OUT_OF_HOST_MEMORY";
        case VK_ERROR_OUT_OF_DEVICE_MEMORY: return "VK_ERROR_OUT_OF_DEVICE_MEMORY";
        case VK_ERROR_INITIALIZATION_FAILED: return "VK_ERROR_INITIALIZATION_FAILED";
        case VK_ERROR_DEVICE_LOST: return "VK_ERROR_DEVICE_LOST";
        case VK_ERROR_INCOMPATIBLE_DRIVER: return "VK_ERROR_INCOMPATIBLE_DRIVER";
        case VK_ERROR_FEATURE_NOT_PRESENT: return "VK_ERROR_FEATURE_NOT_PRESENT";
        default: return "VK_ERROR_UNKNOWN";
    }
}

bool parseUint32(const char* value, std::uint32_t& output) {
    if (!value || !*value) return false;
    errno = 0;
    char* end = nullptr;
    const unsigned long long parsed = std::strtoull(value, &end, 10);
    if (errno != 0 || end == value || *end != '\0' ||
        parsed > std::numeric_limits<std::uint32_t>::max()) return false;
    output = static_cast<std::uint32_t>(parsed);
    return true;
}

bool createHostBuffer(
    VkPhysicalDevice physical,
    VkDevice device,
    VkDeviceSize size,
    BufferResource& output,
    std::string& error
) {
    VkBufferCreateInfo bufferInfo{};
    bufferInfo.sType = VK_STRUCTURE_TYPE_BUFFER_CREATE_INFO;
    bufferInfo.size = size;
    bufferInfo.usage = VK_BUFFER_USAGE_STORAGE_BUFFER_BIT;
    bufferInfo.sharingMode = VK_SHARING_MODE_EXCLUSIVE;
    VkResult result = vkCreateBuffer(device, &bufferInfo, nullptr, &output.buffer);
    if (result != VK_SUCCESS) {
        error = std::string("vkCreateBuffer: ") + resultName(result);
        return false;
    }

    VkMemoryRequirements requirements{};
    vkGetBufferMemoryRequirements(device, output.buffer, &requirements);
    VkPhysicalDeviceMemoryProperties memoryProperties{};
    vkGetPhysicalDeviceMemoryProperties(physical, &memoryProperties);

    std::uint32_t memoryType = UINT32_MAX;
    constexpr VkMemoryPropertyFlags required =
        VK_MEMORY_PROPERTY_HOST_VISIBLE_BIT | VK_MEMORY_PROPERTY_HOST_COHERENT_BIT;
    for (std::uint32_t index = 0; index < memoryProperties.memoryTypeCount; ++index) {
        if ((requirements.memoryTypeBits & (1u << index)) != 0 &&
            (memoryProperties.memoryTypes[index].propertyFlags & required) == required) {
            memoryType = index;
            break;
        }
    }
    if (memoryType == UINT32_MAX) {
        error = "no HOST_VISIBLE and HOST_COHERENT memory type";
        return false;
    }

    VkMemoryAllocateInfo allocationInfo{};
    allocationInfo.sType = VK_STRUCTURE_TYPE_MEMORY_ALLOCATE_INFO;
    allocationInfo.allocationSize = requirements.size;
    allocationInfo.memoryTypeIndex = memoryType;
    result = vkAllocateMemory(device, &allocationInfo, nullptr, &output.memory);
    if (result != VK_SUCCESS) {
        error = std::string("vkAllocateMemory: ") + resultName(result);
        return false;
    }
    result = vkBindBufferMemory(device, output.buffer, output.memory, 0);
    if (result != VK_SUCCESS) {
        error = std::string("vkBindBufferMemory: ") + resultName(result);
        return false;
    }
    result = vkMapMemory(device, output.memory, 0, size, 0, &output.mapped);
    if (result != VK_SUCCESS) {
        error = std::string("vkMapMemory: ") + resultName(result);
        return false;
    }
    return true;
}

bool runResize(
    const std::vector<std::uint8_t>& input,
    const ResizeParameters& parameters,
    std::istream* batchInput = nullptr,
    std::uint32_t frameCount = 1
) {
    VkInstance instance = VK_NULL_HANDLE;
    VkDevice device = VK_NULL_HANDLE;
    VkShaderModule shader = VK_NULL_HANDLE;
    VkDescriptorSetLayout descriptorLayout = VK_NULL_HANDLE;
    VkPipelineLayout pipelineLayout = VK_NULL_HANDLE;
    VkPipeline pipeline = VK_NULL_HANDLE;
    VkDescriptorPool descriptorPool = VK_NULL_HANDLE;
    VkCommandPool commandPool = VK_NULL_HANDLE;
    VkFence fence = VK_NULL_HANDLE;
    BufferResource sourceBuffer;
    BufferResource outputBuffer;
    bool submitted = false;

    auto cleanup = [&]() {
        if (device != VK_NULL_HANDLE) {
            if (submitted) vkDeviceWaitIdle(device);
            if (sourceBuffer.mapped) vkUnmapMemory(device, sourceBuffer.memory);
            if (outputBuffer.mapped) vkUnmapMemory(device, outputBuffer.memory);
            if (fence != VK_NULL_HANDLE) vkDestroyFence(device, fence, nullptr);
            if (commandPool != VK_NULL_HANDLE) vkDestroyCommandPool(device, commandPool, nullptr);
            if (pipeline != VK_NULL_HANDLE) vkDestroyPipeline(device, pipeline, nullptr);
            if (pipelineLayout != VK_NULL_HANDLE) vkDestroyPipelineLayout(device, pipelineLayout, nullptr);
            if (descriptorPool != VK_NULL_HANDLE) vkDestroyDescriptorPool(device, descriptorPool, nullptr);
            if (descriptorLayout != VK_NULL_HANDLE) vkDestroyDescriptorSetLayout(device, descriptorLayout, nullptr);
            if (shader != VK_NULL_HANDLE) vkDestroyShaderModule(device, shader, nullptr);
            if (sourceBuffer.buffer != VK_NULL_HANDLE) vkDestroyBuffer(device, sourceBuffer.buffer, nullptr);
            if (sourceBuffer.memory != VK_NULL_HANDLE) vkFreeMemory(device, sourceBuffer.memory, nullptr);
            if (outputBuffer.buffer != VK_NULL_HANDLE) vkDestroyBuffer(device, outputBuffer.buffer, nullptr);
            if (outputBuffer.memory != VK_NULL_HANDLE) vkFreeMemory(device, outputBuffer.memory, nullptr);
            vkDestroyDevice(device, nullptr);
        }
        if (instance != VK_NULL_HANDLE) vkDestroyInstance(instance, nullptr);
    };

    auto fail = [&](const std::string& message) {
        std::cerr << "VULKAN_ERROR|" << message << '\n';
        cleanup();
        return false;
    };

    VkApplicationInfo applicationInfo{};
    applicationInfo.sType = VK_STRUCTURE_TYPE_APPLICATION_INFO;
    applicationInfo.pApplicationName = "Chiru GPU Sticker";
    applicationInfo.applicationVersion = VK_MAKE_VERSION(1, 0, 0);
    applicationInfo.pEngineName = "Chiru Media Engine";
    applicationInfo.engineVersion = VK_MAKE_VERSION(1, 0, 0);
    applicationInfo.apiVersion = VK_API_VERSION_1_0;
    VkInstanceCreateInfo instanceInfo{};
    instanceInfo.sType = VK_STRUCTURE_TYPE_INSTANCE_CREATE_INFO;
    instanceInfo.pApplicationInfo = &applicationInfo;
    VkResult result = vkCreateInstance(&instanceInfo, nullptr, &instance);
    if (result != VK_SUCCESS) return fail(std::string("vkCreateInstance: ") + resultName(result));

    std::uint32_t physicalCount = 0;
    result = vkEnumeratePhysicalDevices(instance, &physicalCount, nullptr);
    if (result != VK_SUCCESS || physicalCount == 0) return fail("no Vulkan physical devices");
    std::vector<VkPhysicalDevice> physicalDevices(physicalCount);
    result = vkEnumeratePhysicalDevices(instance, &physicalCount, physicalDevices.data());
    if (result != VK_SUCCESS) return fail(std::string("vkEnumeratePhysicalDevices: ") + resultName(result));

    VkPhysicalDevice physical = VK_NULL_HANDLE;
    VkPhysicalDeviceProperties selectedProperties{};
    std::uint32_t queueFamilyIndex = UINT32_MAX;
    int selectedScore = 0;

    for (VkPhysicalDevice candidate : physicalDevices) {
        VkPhysicalDeviceProperties properties{};
        vkGetPhysicalDeviceProperties(candidate, &properties);
        int score = 0;
        switch (properties.deviceType) {
            case VK_PHYSICAL_DEVICE_TYPE_DISCRETE_GPU: score = 3; break;
            case VK_PHYSICAL_DEVICE_TYPE_INTEGRATED_GPU: score = 2; break;
            case VK_PHYSICAL_DEVICE_TYPE_VIRTUAL_GPU: score = 1; break;
            default: continue;
        }

        std::uint32_t familyCount = 0;
        vkGetPhysicalDeviceQueueFamilyProperties(candidate, &familyCount, nullptr);
        std::vector<VkQueueFamilyProperties> families(familyCount);
        vkGetPhysicalDeviceQueueFamilyProperties(candidate, &familyCount, families.data());
        for (std::uint32_t index = 0; index < familyCount; ++index) {
            if (families[index].queueCount > 0 &&
                (families[index].queueFlags & VK_QUEUE_COMPUTE_BIT) != 0 &&
                score > selectedScore) {
                physical = candidate;
                selectedProperties = properties;
                queueFamilyIndex = index;
                selectedScore = score;
                break;
            }
        }
    }

    if (physical == VK_NULL_HANDLE || queueFamilyIndex == UINT32_MAX)
        return fail("no physical GPU with a compute queue");

    const VkDeviceSize inputBytes = static_cast<VkDeviceSize>(input.size());
    if (inputBytes > selectedProperties.limits.maxStorageBufferRange ||
        kOutputBytes > selectedProperties.limits.maxStorageBufferRange)
        return fail("image buffers exceed maxStorageBufferRange");

    const float queuePriority = 1.0f;
    VkDeviceQueueCreateInfo queueInfo{};
    queueInfo.sType = VK_STRUCTURE_TYPE_DEVICE_QUEUE_CREATE_INFO;
    queueInfo.queueFamilyIndex = queueFamilyIndex;
    queueInfo.queueCount = 1;
    queueInfo.pQueuePriorities = &queuePriority;
    VkDeviceCreateInfo deviceInfo{};
    deviceInfo.sType = VK_STRUCTURE_TYPE_DEVICE_CREATE_INFO;
    deviceInfo.queueCreateInfoCount = 1;
    deviceInfo.pQueueCreateInfos = &queueInfo;
    result = vkCreateDevice(physical, &deviceInfo, nullptr, &device);
    if (result != VK_SUCCESS) return fail(std::string("vkCreateDevice: ") + resultName(result));

    VkQueue queue = VK_NULL_HANDLE;
    vkGetDeviceQueue(device, queueFamilyIndex, 0, &queue);

    std::string bufferError;
    if (!createHostBuffer(physical, device, inputBytes, sourceBuffer, bufferError)) return fail(bufferError);
    if (!createHostBuffer(physical, device, kOutputBytes, outputBuffer, bufferError)) return fail(bufferError);
    std::memcpy(sourceBuffer.mapped, input.data(), input.size());
    std::memset(outputBuffer.mapped, 0, static_cast<std::size_t>(kOutputBytes));

    VkShaderModuleCreateInfo shaderInfo{};
    shaderInfo.sType = VK_STRUCTURE_TYPE_SHADER_MODULE_CREATE_INFO;
    shaderInfo.codeSize = sizeof(kResizeShaderSpv);
    shaderInfo.pCode = kResizeShaderSpv;
    result = vkCreateShaderModule(device, &shaderInfo, nullptr, &shader);
    if (result != VK_SUCCESS) return fail(std::string("vkCreateShaderModule: ") + resultName(result));

    VkDescriptorSetLayoutBinding bindings[2]{};
    for (std::uint32_t index = 0; index < 2; ++index) {
        bindings[index].binding = index;
        bindings[index].descriptorType = VK_DESCRIPTOR_TYPE_STORAGE_BUFFER;
        bindings[index].descriptorCount = 1;
        bindings[index].stageFlags = VK_SHADER_STAGE_COMPUTE_BIT;
    }
    VkDescriptorSetLayoutCreateInfo descriptorLayoutInfo{};
    descriptorLayoutInfo.sType = VK_STRUCTURE_TYPE_DESCRIPTOR_SET_LAYOUT_CREATE_INFO;
    descriptorLayoutInfo.bindingCount = 2;
    descriptorLayoutInfo.pBindings = bindings;
    result = vkCreateDescriptorSetLayout(device, &descriptorLayoutInfo, nullptr, &descriptorLayout);
    if (result != VK_SUCCESS) return fail(std::string("vkCreateDescriptorSetLayout: ") + resultName(result));

    VkPushConstantRange pushRange{};
    pushRange.stageFlags = VK_SHADER_STAGE_COMPUTE_BIT;
    pushRange.size = sizeof(ResizeParameters);
    VkPipelineLayoutCreateInfo pipelineLayoutInfo{};
    pipelineLayoutInfo.sType = VK_STRUCTURE_TYPE_PIPELINE_LAYOUT_CREATE_INFO;
    pipelineLayoutInfo.setLayoutCount = 1;
    pipelineLayoutInfo.pSetLayouts = &descriptorLayout;
    pipelineLayoutInfo.pushConstantRangeCount = 1;
    pipelineLayoutInfo.pPushConstantRanges = &pushRange;
    result = vkCreatePipelineLayout(device, &pipelineLayoutInfo, nullptr, &pipelineLayout);
    if (result != VK_SUCCESS) return fail(std::string("vkCreatePipelineLayout: ") + resultName(result));

    VkPipelineShaderStageCreateInfo shaderStage{};
    shaderStage.sType = VK_STRUCTURE_TYPE_PIPELINE_SHADER_STAGE_CREATE_INFO;
    shaderStage.stage = VK_SHADER_STAGE_COMPUTE_BIT;
    shaderStage.module = shader;
    shaderStage.pName = "main";
    VkComputePipelineCreateInfo pipelineInfo{};
    pipelineInfo.sType = VK_STRUCTURE_TYPE_COMPUTE_PIPELINE_CREATE_INFO;
    pipelineInfo.stage = shaderStage;
    pipelineInfo.layout = pipelineLayout;
    result = vkCreateComputePipelines(device, VK_NULL_HANDLE, 1, &pipelineInfo, nullptr, &pipeline);
    if (result != VK_SUCCESS) return fail(std::string("vkCreateComputePipelines: ") + resultName(result));

    VkDescriptorPoolSize poolSize{};
    poolSize.type = VK_DESCRIPTOR_TYPE_STORAGE_BUFFER;
    poolSize.descriptorCount = 2;
    VkDescriptorPoolCreateInfo poolInfo{};
    poolInfo.sType = VK_STRUCTURE_TYPE_DESCRIPTOR_POOL_CREATE_INFO;
    poolInfo.maxSets = 1;
    poolInfo.poolSizeCount = 1;
    poolInfo.pPoolSizes = &poolSize;
    result = vkCreateDescriptorPool(device, &poolInfo, nullptr, &descriptorPool);
    if (result != VK_SUCCESS) return fail(std::string("vkCreateDescriptorPool: ") + resultName(result));

    VkDescriptorSetAllocateInfo setInfo{};
    setInfo.sType = VK_STRUCTURE_TYPE_DESCRIPTOR_SET_ALLOCATE_INFO;
    setInfo.descriptorPool = descriptorPool;
    setInfo.descriptorSetCount = 1;
    setInfo.pSetLayouts = &descriptorLayout;
    VkDescriptorSet descriptorSet = VK_NULL_HANDLE;
    result = vkAllocateDescriptorSets(device, &setInfo, &descriptorSet);
    if (result != VK_SUCCESS) return fail(std::string("vkAllocateDescriptorSets: ") + resultName(result));

    VkDescriptorBufferInfo bufferInfos[2]{};
    bufferInfos[0] = {sourceBuffer.buffer, 0, inputBytes};
    bufferInfos[1] = {outputBuffer.buffer, 0, kOutputBytes};
    VkWriteDescriptorSet writes[2]{};
    for (std::uint32_t index = 0; index < 2; ++index) {
        writes[index].sType = VK_STRUCTURE_TYPE_WRITE_DESCRIPTOR_SET;
        writes[index].dstSet = descriptorSet;
        writes[index].dstBinding = index;
        writes[index].descriptorCount = 1;
        writes[index].descriptorType = VK_DESCRIPTOR_TYPE_STORAGE_BUFFER;
        writes[index].pBufferInfo = &bufferInfos[index];
    }
    vkUpdateDescriptorSets(device, 2, writes, 0, nullptr);

    VkCommandPoolCreateInfo commandPoolInfo{};
    commandPoolInfo.sType = VK_STRUCTURE_TYPE_COMMAND_POOL_CREATE_INFO;
    commandPoolInfo.queueFamilyIndex = queueFamilyIndex;
    commandPoolInfo.flags = VK_COMMAND_POOL_CREATE_TRANSIENT_BIT;
    result = vkCreateCommandPool(device, &commandPoolInfo, nullptr, &commandPool);
    if (result != VK_SUCCESS) return fail(std::string("vkCreateCommandPool: ") + resultName(result));

    VkCommandBufferAllocateInfo commandAllocateInfo{};
    commandAllocateInfo.sType = VK_STRUCTURE_TYPE_COMMAND_BUFFER_ALLOCATE_INFO;
    commandAllocateInfo.commandPool = commandPool;
    commandAllocateInfo.level = VK_COMMAND_BUFFER_LEVEL_PRIMARY;
    commandAllocateInfo.commandBufferCount = 1;
    VkCommandBuffer commandBuffer = VK_NULL_HANDLE;
    result = vkAllocateCommandBuffers(device, &commandAllocateInfo, &commandBuffer);
    if (result != VK_SUCCESS) return fail(std::string("vkAllocateCommandBuffers: ") + resultName(result));

    VkCommandBufferBeginInfo beginInfo{};
    beginInfo.sType = VK_STRUCTURE_TYPE_COMMAND_BUFFER_BEGIN_INFO;
    // The command buffer is resubmitted for every frame in a batch.
    beginInfo.flags = 0;
    result = vkBeginCommandBuffer(commandBuffer, &beginInfo);
    if (result != VK_SUCCESS) return fail(std::string("vkBeginCommandBuffer: ") + resultName(result));

    vkCmdBindPipeline(commandBuffer, VK_PIPELINE_BIND_POINT_COMPUTE, pipeline);
    vkCmdBindDescriptorSets(commandBuffer, VK_PIPELINE_BIND_POINT_COMPUTE,
        pipelineLayout, 0, 1, &descriptorSet, 0, nullptr);
    vkCmdPushConstants(commandBuffer, pipelineLayout, VK_SHADER_STAGE_COMPUTE_BIT,
        0, sizeof(parameters), &parameters);
    vkCmdDispatch(commandBuffer, (kTargetSize + 7u) / 8u, (kTargetSize + 7u) / 8u, 1);

    VkMemoryBarrier memoryBarrier{};
    memoryBarrier.sType = VK_STRUCTURE_TYPE_MEMORY_BARRIER;
    memoryBarrier.srcAccessMask = VK_ACCESS_SHADER_WRITE_BIT;
    memoryBarrier.dstAccessMask = VK_ACCESS_HOST_READ_BIT;
    vkCmdPipelineBarrier(commandBuffer, VK_PIPELINE_STAGE_COMPUTE_SHADER_BIT,
        VK_PIPELINE_STAGE_HOST_BIT, 0, 1, &memoryBarrier, 0, nullptr, 0, nullptr);

    result = vkEndCommandBuffer(commandBuffer);
    if (result != VK_SUCCESS) return fail(std::string("vkEndCommandBuffer: ") + resultName(result));

    VkFenceCreateInfo fenceInfo{};
    fenceInfo.sType = VK_STRUCTURE_TYPE_FENCE_CREATE_INFO;
    result = vkCreateFence(device, &fenceInfo, nullptr, &fence);
    if (result != VK_SUCCESS) return fail(std::string("vkCreateFence: ") + resultName(result));
    VkSubmitInfo submitInfo{};
    submitInfo.sType = VK_STRUCTURE_TYPE_SUBMIT_INFO;
    submitInfo.commandBufferCount = 1;
    submitInfo.pCommandBuffers = &commandBuffer;

    for (std::uint32_t frameIndex = 0; frameIndex < frameCount; ++frameIndex) {
        if (frameIndex > 0) {
            std::vector<std::uint8_t> nextFrame(input.size());
            batchInput->read(reinterpret_cast<char*>(nextFrame.data()),
                static_cast<std::streamsize>(nextFrame.size()));
            if (batchInput->gcount() != static_cast<std::streamsize>(nextFrame.size()))
                return fail("incomplete RGBA frame in batch");
            std::memcpy(sourceBuffer.mapped, nextFrame.data(), nextFrame.size());
            std::memset(outputBuffer.mapped, 0, static_cast<std::size_t>(kOutputBytes));

            result = vkResetFences(device, 1, &fence);
            if (result != VK_SUCCESS) return fail(std::string("vkResetFences: ") + resultName(result));
        }

        result = vkQueueSubmit(queue, 1, &submitInfo, fence);
        if (result != VK_SUCCESS) return fail(std::string("vkQueueSubmit: ") + resultName(result));
        submitted = true;
        result = vkWaitForFences(device, 1, &fence, VK_TRUE, UINT64_MAX);
        if (result != VK_SUCCESS) return fail(std::string("vkWaitForFences: ") + resultName(result));

        std::cout.write(static_cast<const char*>(outputBuffer.mapped),
            static_cast<std::streamsize>(kOutputBytes));
        std::cout.flush();
        if (!std::cout.good()) return fail("failed to write RGBA output frame");
    }

    if (batchInput != nullptr && batchInput->peek() != std::char_traits<char>::eof())
        return fail("unexpected trailing RGBA input bytes");

    if (batchInput != nullptr) {
        std::cerr << "VULKAN_OK|GPU|" << selectedProperties.deviceName
                  << "|frames=" << frameCount << '\n';
    } else {
        std::cerr << "VULKAN_OK|GPU|" << selectedProperties.deviceName << '\n';
    }
    cleanup();
    return true;
}


bool hasDeviceExtension(
    const std::vector<VkExtensionProperties>& extensions,
    const char* requested
) {
    for (const VkExtensionProperties& extension : extensions) {
        if (std::strcmp(extension.extensionName, requested) == 0) return true;
    }
    return false;
}

struct H264ProfileProbe {
    bool supported = false;
    bool sampled420 = false;
    std::uint32_t maxLevel = 0;
    std::uint32_t maxWidth = 0;
    std::uint32_t maxHeight = 0;
};

#if defined(VK_KHR_video_queue) && defined(VK_KHR_video_decode_queue) && defined(VK_KHR_video_decode_h264)
H264ProfileProbe probeH264Profile(
    VkPhysicalDevice physical,
    PFN_vkGetPhysicalDeviceVideoCapabilitiesKHR getCapabilities,
    PFN_vkGetPhysicalDeviceVideoFormatPropertiesKHR getFormats,
    StdVideoH264ProfileIdc profileIdc
) {
    H264ProfileProbe output{};
    if (getCapabilities == nullptr || getFormats == nullptr) return output;

    VkVideoDecodeH264ProfileInfoKHR codecProfile{};
    codecProfile.sType = VK_STRUCTURE_TYPE_VIDEO_DECODE_H264_PROFILE_INFO_KHR;
    codecProfile.stdProfileIdc = profileIdc;
    codecProfile.pictureLayout = VK_VIDEO_DECODE_H264_PICTURE_LAYOUT_PROGRESSIVE_KHR;

    VkVideoProfileInfoKHR profile{};
    profile.sType = VK_STRUCTURE_TYPE_VIDEO_PROFILE_INFO_KHR;
    profile.pNext = &codecProfile;
    profile.videoCodecOperation = VK_VIDEO_CODEC_OPERATION_DECODE_H264_BIT_KHR;
    profile.chromaSubsampling = VK_VIDEO_CHROMA_SUBSAMPLING_420_BIT_KHR;
    profile.lumaBitDepth = VK_VIDEO_COMPONENT_BIT_DEPTH_8_BIT_KHR;
    profile.chromaBitDepth = VK_VIDEO_COMPONENT_BIT_DEPTH_8_BIT_KHR;

    VkVideoDecodeH264CapabilitiesKHR h264Capabilities{};
    h264Capabilities.sType = VK_STRUCTURE_TYPE_VIDEO_DECODE_H264_CAPABILITIES_KHR;

    VkVideoDecodeCapabilitiesKHR decodeCapabilities{};
    decodeCapabilities.sType = VK_STRUCTURE_TYPE_VIDEO_DECODE_CAPABILITIES_KHR;
    decodeCapabilities.pNext = &h264Capabilities;

    VkVideoCapabilitiesKHR capabilities{};
    capabilities.sType = VK_STRUCTURE_TYPE_VIDEO_CAPABILITIES_KHR;
    capabilities.pNext = &decodeCapabilities;

    const VkResult capabilityResult = getCapabilities(physical, &profile, &capabilities);
    if (capabilityResult != VK_SUCCESS) return output;

    output.supported = true;
    output.maxLevel = static_cast<std::uint32_t>(h264Capabilities.maxLevelIdc);
    output.maxWidth = capabilities.maxCodedExtent.width;
    output.maxHeight = capabilities.maxCodedExtent.height;

    VkVideoProfileListInfoKHR profileList{};
    profileList.sType = VK_STRUCTURE_TYPE_VIDEO_PROFILE_LIST_INFO_KHR;
    profileList.profileCount = 1;
    profileList.pProfiles = &profile;

    VkPhysicalDeviceVideoFormatInfoKHR formatInfo{};
    formatInfo.sType = VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_VIDEO_FORMAT_INFO_KHR;
    formatInfo.pNext = &profileList;
    formatInfo.imageUsage = VK_IMAGE_USAGE_VIDEO_DECODE_DST_BIT_KHR | VK_IMAGE_USAGE_SAMPLED_BIT;

    std::uint32_t formatCount = 0;
    VkResult formatResult = getFormats(physical, &formatInfo, &formatCount, nullptr);
    if (formatResult != VK_SUCCESS || formatCount == 0) return output;

    std::vector<VkVideoFormatPropertiesKHR> formats(formatCount);
    for (VkVideoFormatPropertiesKHR& format : formats) {
        format.sType = VK_STRUCTURE_TYPE_VIDEO_FORMAT_PROPERTIES_KHR;
    }
    formatResult = getFormats(physical, &formatInfo, &formatCount, formats.data());
    if (formatResult != VK_SUCCESS) return output;

    const VkImageUsageFlags requiredUsage =
        VK_IMAGE_USAGE_VIDEO_DECODE_DST_BIT_KHR | VK_IMAGE_USAGE_SAMPLED_BIT;
    for (const VkVideoFormatPropertiesKHR& format : formats) {
        const bool yuv420 =
            format.format == VK_FORMAT_G8_B8R8_2PLANE_420_UNORM ||
            format.format == VK_FORMAT_G8_B8_R8_3PLANE_420_UNORM;
        if (yuv420 && (format.imageUsageFlags & requiredUsage) == requiredUsage) {
            output.sampled420 = true;
            break;
        }
    }
    return output;
}
#endif

int probeVulkanCapabilities() {
    std::uint32_t loaderVersion = VK_API_VERSION_1_0;
    const auto enumerateInstanceVersion =
        reinterpret_cast<PFN_vkEnumerateInstanceVersion>(
            vkGetInstanceProcAddr(VK_NULL_HANDLE, "vkEnumerateInstanceVersion")
        );
    if (enumerateInstanceVersion != nullptr) {
        enumerateInstanceVersion(&loaderVersion);
    }
    const bool instance11 =
        VK_VERSION_MAJOR(loaderVersion) > 1 ||
        (VK_VERSION_MAJOR(loaderVersion) == 1 && VK_VERSION_MINOR(loaderVersion) >= 1);

    VkApplicationInfo applicationInfo{};
    applicationInfo.sType = VK_STRUCTURE_TYPE_APPLICATION_INFO;
    applicationInfo.pApplicationName = "Chiru GPU capability probe";
    applicationInfo.applicationVersion = VK_MAKE_VERSION(0, 1, 0);
    applicationInfo.pEngineName = "Chiru Media Engine";
    applicationInfo.engineVersion = VK_MAKE_VERSION(1, 0, 0);
    applicationInfo.apiVersion = instance11 ? VK_API_VERSION_1_1 : VK_API_VERSION_1_0;

    VkInstanceCreateInfo instanceInfo{};
    instanceInfo.sType = VK_STRUCTURE_TYPE_INSTANCE_CREATE_INFO;
    instanceInfo.pApplicationInfo = &applicationInfo;

    VkInstance instance = VK_NULL_HANDLE;
    VkResult result = vkCreateInstance(&instanceInfo, nullptr, &instance);
    if (result != VK_SUCCESS) {
        std::cerr << "VULKAN_PROBE_ERROR|vkCreateInstance:" << resultName(result) << '\n';
        return 1;
    }

    std::uint32_t physicalCount = 0;
    result = vkEnumeratePhysicalDevices(instance, &physicalCount, nullptr);
    if (result != VK_SUCCESS || physicalCount == 0) {
        std::cerr << "VULKAN_PROBE_ERROR|no Vulkan physical devices:"
                  << resultName(result) << '\n';
        vkDestroyInstance(instance, nullptr);
        return 1;
    }

    std::vector<VkPhysicalDevice> physicalDevices(physicalCount);
    result = vkEnumeratePhysicalDevices(instance, &physicalCount, physicalDevices.data());
    if (result != VK_SUCCESS) {
        std::cerr << "VULKAN_PROBE_ERROR|vkEnumeratePhysicalDevices:"
                  << resultName(result) << '\n';
        vkDestroyInstance(instance, nullptr);
        return 1;
    }

    std::uint32_t reportedDevices = 0;
    for (VkPhysicalDevice physical : physicalDevices) {
        VkPhysicalDeviceProperties properties{};
        vkGetPhysicalDeviceProperties(physical, &properties);
        if (properties.deviceType == VK_PHYSICAL_DEVICE_TYPE_CPU) continue;

        std::uint32_t extensionCount = 0;
        result = vkEnumerateDeviceExtensionProperties(physical, nullptr, &extensionCount, nullptr);
        if (result != VK_SUCCESS) {
            std::cerr << "VULKAN_PROBE_ERROR|vkEnumerateDeviceExtensionProperties:"
                      << resultName(result) << '\n';
            vkDestroyInstance(instance, nullptr);
            return 1;
        }

        std::vector<VkExtensionProperties> extensions(extensionCount);
        if (extensionCount > 0) {
            result = vkEnumerateDeviceExtensionProperties(
                physical, nullptr, &extensionCount, extensions.data()
            );
            if (result != VK_SUCCESS) {
                std::cerr << "VULKAN_PROBE_ERROR|read device extensions:"
                          << resultName(result) << '\n';
                vkDestroyInstance(instance, nullptr);
                return 1;
            }
        }

        bool computeQueue = false;
        std::uint32_t familyCount = 0;
        vkGetPhysicalDeviceQueueFamilyProperties(physical, &familyCount, nullptr);
        std::vector<VkQueueFamilyProperties> families(familyCount);
        if (familyCount > 0) {
            vkGetPhysicalDeviceQueueFamilyProperties(physical, &familyCount, families.data());
            for (const VkQueueFamilyProperties& family : families) {
                if (family.queueCount > 0 && (family.queueFlags & VK_QUEUE_COMPUTE_BIT) != 0) {
                    computeQueue = true;
                    break;
                }
            }
        }

        const bool videoQueueExtension = hasDeviceExtension(extensions, "VK_KHR_video_queue");
        const bool videoDecodeQueueExtension =
            hasDeviceExtension(extensions, "VK_KHR_video_decode_queue");
        const bool h264DecodeExtension =
            hasDeviceExtension(extensions, "VK_KHR_video_decode_h264");
        bool h264DecodeQueue = false;
        H264ProfileProbe baseline{};
        H264ProfileProbe mainProfile{};
        H264ProfileProbe high{};
#if defined(VK_KHR_video_queue) && defined(VK_KHR_video_decode_queue) && defined(VK_KHR_video_decode_h264)
        if (instance11 && properties.apiVersion >= VK_API_VERSION_1_1 &&
            videoQueueExtension && videoDecodeQueueExtension && h264DecodeExtension) {
            const auto getQueueFamilyProperties2 =
                reinterpret_cast<PFN_vkGetPhysicalDeviceQueueFamilyProperties2>(
                    vkGetInstanceProcAddr(instance, "vkGetPhysicalDeviceQueueFamilyProperties2")
                );
            const auto getVideoCapabilities =
                reinterpret_cast<PFN_vkGetPhysicalDeviceVideoCapabilitiesKHR>(
                    vkGetInstanceProcAddr(instance, "vkGetPhysicalDeviceVideoCapabilitiesKHR")
                );
            const auto getVideoFormats =
                reinterpret_cast<PFN_vkGetPhysicalDeviceVideoFormatPropertiesKHR>(
                    vkGetInstanceProcAddr(instance, "vkGetPhysicalDeviceVideoFormatPropertiesKHR")
                );

            if (getQueueFamilyProperties2 != nullptr &&
                getVideoCapabilities != nullptr && getVideoFormats != nullptr) {
                std::vector<VkQueueFamilyProperties2> familyProperties2(familyCount);
                std::vector<VkQueueFamilyVideoPropertiesKHR> videoProperties(familyCount);
                for (std::uint32_t index = 0; index < familyCount; ++index) {
                    familyProperties2[index].sType = VK_STRUCTURE_TYPE_QUEUE_FAMILY_PROPERTIES_2;
                    videoProperties[index].sType = VK_STRUCTURE_TYPE_QUEUE_FAMILY_VIDEO_PROPERTIES_KHR;
                    familyProperties2[index].pNext = &videoProperties[index];
                }
                if (familyCount > 0) {
                    getQueueFamilyProperties2(physical, &familyCount, familyProperties2.data());
                    for (std::uint32_t index = 0; index < familyCount; ++index) {
                        const VkQueueFamilyProperties& queue = familyProperties2[index].queueFamilyProperties;
                        if (queue.queueCount > 0 &&
                            (queue.queueFlags & VK_QUEUE_VIDEO_DECODE_BIT_KHR) != 0 &&
                            (videoProperties[index].videoCodecOperations &
                             VK_VIDEO_CODEC_OPERATION_DECODE_H264_BIT_KHR) != 0) {
                            h264DecodeQueue = true;
                            break;
                        }
                    }
                }

                if (h264DecodeQueue) {
                    baseline = probeH264Profile(
                        physical, getVideoCapabilities, getVideoFormats,
                        STD_VIDEO_H264_PROFILE_IDC_BASELINE
                    );
                    mainProfile = probeH264Profile(
                        physical, getVideoCapabilities, getVideoFormats,
                        STD_VIDEO_H264_PROFILE_IDC_MAIN
                    );
                    high = probeH264Profile(
                        physical, getVideoCapabilities, getVideoFormats,
                        STD_VIDEO_H264_PROFILE_IDC_HIGH
                    );
                }
            }
        }
#endif
        const bool h264DecodeReady =
            computeQueue && h264DecodeQueue &&
            ((baseline.supported && baseline.sampled420) ||
             (mainProfile.supported && mainProfile.sampled420) ||
             (high.supported && high.sampled420));

        std::cout << "VULKAN_GPU|"
                  << properties.deviceName
                  << "|api=" << VK_VERSION_MAJOR(properties.apiVersion)
                  << '.' << VK_VERSION_MINOR(properties.apiVersion)
                  << '.' << VK_VERSION_PATCH(properties.apiVersion)
                  << "|compute_queue=" << (computeQueue ? 1 : 0)
                  << "|video_queue_ext=" << (videoQueueExtension ? 1 : 0)
                  << "|video_decode_queue_ext=" << (videoDecodeQueueExtension ? 1 : 0)
                  << "|h264_decode_ext=" << (h264DecodeExtension ? 1 : 0)
                  << "|h264_decode_queue=" << (h264DecodeQueue ? 1 : 0)
                  << "|h264_baseline_420_8bit=" << ((baseline.supported && baseline.sampled420) ? 1 : 0)
                  << "|h264_main_420_8bit=" << ((mainProfile.supported && mainProfile.sampled420) ? 1 : 0)
                  << "|h264_high_420_8bit=" << ((high.supported && high.sampled420) ? 1 : 0)
                  << "|h264_decode_ready=" << (h264DecodeReady ? 1 : 0)
                  << "|h264_high_max_level=" << high.maxLevel
                  << "|h264_high_max_extent=" << high.maxWidth << 'x' << high.maxHeight
                  << '\n';
        if (h264DecodeReady) {
            std::cout << "VULKAN_VIDEO_H264_READY|" << properties.deviceName << '\n';
        }
        ++reportedDevices;
    }

    vkDestroyInstance(instance, nullptr);
    if (reportedDevices == 0) {
        std::cerr << "VULKAN_PROBE_ERROR|no non-CPU Vulkan physical device found\n";
        return 1;
    }
    return 0;
}

void printUsage() {
    std::cerr << "Usage: chiru-media-vulkan probe\n"
                 "   or: chiru-media-vulkan resize-rgba SOURCE_WIDTH SOURCE_HEIGHT "
                 "CONTENT_WIDTH CONTENT_HEIGHT OFFSET_X OFFSET_Y\n"
                 "   or: chiru-media-vulkan resize-rgba-batch SOURCE_WIDTH SOURCE_HEIGHT "
                 "CONTENT_WIDTH CONTENT_HEIGHT OFFSET_X OFFSET_Y FRAME_COUNT\n";
}
}  // namespace

int main(int argc, char** argv) {
    std::ios::sync_with_stdio(false);
    std::cin.tie(nullptr);

    if (argc == 2 && std::string(argv[1]) == "probe") return probeVulkanCapabilities();

    const bool singleFrame = argc == 8 && std::string(argv[1]) == "resize-rgba";
    const bool batchFrames = argc == 9 && std::string(argv[1]) == "resize-rgba-batch";
    if (!singleFrame && !batchFrames) {
        printUsage();
        return 2;
    }

    ResizeParameters parameters{};
    if (!parseUint32(argv[2], parameters.sourceWidth) ||
        !parseUint32(argv[3], parameters.sourceHeight) ||
        !parseUint32(argv[4], parameters.contentWidth) ||
        !parseUint32(argv[5], parameters.contentHeight) ||
        !parseUint32(argv[6], parameters.offsetX) ||
        !parseUint32(argv[7], parameters.offsetY)) {
        std::cerr << "VULKAN_ERROR|invalid numeric argument\n";
        return 2;
    }

    std::uint32_t frameCount = 1;
    if (batchFrames &&
        (!parseUint32(argv[8], frameCount) ||
         frameCount == 0 || frameCount > kMaximumBatchFrames)) {
        std::cerr << "VULKAN_ERROR|invalid batch frame count\n";
        return 2;
    }

    const std::uint64_t sourcePixels =
        static_cast<std::uint64_t>(parameters.sourceWidth) * parameters.sourceHeight;
    if (parameters.sourceWidth == 0 || parameters.sourceHeight == 0 ||
        sourcePixels > kMaximumPixels ||
        parameters.contentWidth == 0 || parameters.contentHeight == 0 ||
        parameters.contentWidth > kTargetSize || parameters.contentHeight > kTargetSize ||
        parameters.offsetX > kTargetSize || parameters.offsetY > kTargetSize ||
        parameters.offsetX + parameters.contentWidth > kTargetSize ||
        parameters.offsetY + parameters.contentHeight > kTargetSize) {
        std::cerr << "VULKAN_ERROR|invalid image geometry\n";
        return 2;
    }

    const std::uint64_t inputBytes = sourcePixels * 4ull;
    if (inputBytes > static_cast<std::uint64_t>(std::numeric_limits<std::size_t>::max())) {
        std::cerr << "VULKAN_ERROR|input buffer too large\n";
        return 2;
    }
    if (batchFrames && inputBytes * frameCount > kMaximumBatchInputBytes) {
        std::cerr << "VULKAN_ERROR|batch input exceeds 32 MiB\n";
        return 2;
    }

    std::vector<std::uint8_t> input(static_cast<std::size_t>(inputBytes));
    std::cin.read(reinterpret_cast<char*>(input.data()), static_cast<std::streamsize>(input.size()));
    if (std::cin.gcount() != static_cast<std::streamsize>(input.size())) {
        std::cerr << "VULKAN_ERROR|incomplete RGBA input\n";
        return 2;
    }

    if (batchFrames) {
        return runResize(input, parameters, &std::cin, frameCount) ? 0 : 1;
    }
    return runResize(input, parameters) ? 0 : 1;
}

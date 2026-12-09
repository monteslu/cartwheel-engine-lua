# cwpack, the engine's asset packer, built alone from the pinned engine source: for a machine the engine release
# ships no SDK for (an Intel Mac). It is the engine's tools/cwpack/CMakeLists.txt and the parts of its
# cmake/deps.cmake cwpack links, with nothing else of the engine (no SDL, GLES, Dawn): the same sources and flags.
#
#   cmake -S cmake/cwpack -B <build> -G Ninja -DCMAKE_BUILD_TYPE=Release -DCW_ENGINE_SRC=<engine source>
#   cmake --build <build> --target cwpack
#
# <engine source> is the engine's tree at the SDK's commit with its dependencies fetched into deps/
# (scripts/fetch-deps.sh --only three.c,meshoptimizer,basis_universal,lz4,miniaudio,wasmcart-libs,stb).
# scripts/build-cwpack.sh does all of it.
cmake_minimum_required(VERSION 3.20)
project(cwpack C CXX)
set(CMAKE_C_STANDARD 17)
set(CMAKE_C_STANDARD_REQUIRED ON)
set(CMAKE_CXX_STANDARD 17)
set(CW_ENGINE_SRC "" CACHE PATH "the engine's source tree at the pinned commit, its deps/ fetched")
if(NOT EXISTS ${CW_ENGINE_SRC}/tools/cwpack/main.c)
  message(FATAL_ERROR "CW_ENGINE_SRC (${CW_ENGINE_SRC}) is not the engine's source: no tools/cwpack/main.c")
endif()
set(E ${CW_ENGINE_SRC})
set(DEPS ${E}/deps)
set(T3 ${DEPS}/three.c)
find_package(Threads REQUIRED)

# three.c: only what cwpack calls (loaders, glTF, math); its renderer is never linked by cwpack
set(_t3 math core geometry curves animation raycaster loaders gltf)
list(TRANSFORM _t3 PREPEND ${T3}/src/)
list(TRANSFORM _t3 APPEND .c)
add_library(three STATIC ${_t3})
target_include_directories(three PUBLIC ${T3}/include PRIVATE ${T3}/src ${T3}/third_party)
target_compile_options(three PRIVATE -O2 -w)
target_compile_definitions(three PRIVATE _POSIX_C_SOURCE=200809L NDEBUG T3_TABLE_CORE)

add_library(cw_miniaudio STATIC ${E}/src/third_party/miniaudio_impl.c)
target_include_directories(cw_miniaudio PUBLIC ${DEPS}/miniaudio)
target_compile_definitions(cw_miniaudio PUBLIC MA_NO_DEVICE_IO MA_NO_THREADING
  PRIVATE MA_NO_SSE2 MA_NO_AVX2 MA_NO_NEON MA_DR_MP3_NO_SIMD MA_DR_FLAC_NO_SIMD)
target_compile_options(cw_miniaudio PRIVATE -O2 -w)
target_link_libraries(cw_miniaudio PUBLIC ${CMAKE_DL_LIBS})

file(GLOB _mo ${DEPS}/meshoptimizer/src/*.cpp)
add_library(meshoptimizer STATIC ${_mo})
target_include_directories(meshoptimizer PUBLIC ${DEPS}/meshoptimizer/src)
target_compile_options(meshoptimizer PRIVATE -O2 -w -fno-exceptions -fno-rtti)

set(_wcl ${DEPS}/wasmcart-libs/packages)
add_library(cw_ogg STATIC ${_wcl}/ogg/vendor/src/bitwise.c ${_wcl}/ogg/vendor/src/framing.c)
target_include_directories(cw_ogg PUBLIC ${_wcl}/ogg/vendor/include)
target_compile_options(cw_ogg PRIVATE -O2 -w)

# opus with the engine's patches, in the build tree
set(_opus_src ${CMAKE_BINARY_DIR}/opus-src)
file(REMOVE_RECURSE ${_opus_src})
file(COPY ${_wcl}/opus/vendor/src/ DESTINATION ${_opus_src})
file(GLOB _opus_patches ${E}/patches/opus/*.patch)
foreach(_p ${_opus_patches})
  execute_process(COMMAND patch -s -p1 -i ${_p} WORKING_DIRECTORY ${_opus_src} RESULT_VARIABLE _r)
  if(NOT _r EQUAL 0)
    message(FATAL_ERROR "opus: ${_p} does not apply")
  endif()
endforeach()
file(STRINGS ${_wcl}/opus/sources.txt _opus_srcs REGEX "^[^#].*\\.c$")
list(FILTER _opus_srcs EXCLUDE REGEX "^silk/float/")
file(GLOB _opus_fix RELATIVE ${_opus_src} ${_opus_src}/silk/fixed/*.c)
list(APPEND _opus_srcs ${_opus_fix})
list(TRANSFORM _opus_srcs PREPEND ${_opus_src}/)
add_library(cw_opus STATIC ${_opus_srcs})
target_include_directories(cw_opus PUBLIC ${_wcl}/opus/vendor/include/opus
  PRIVATE ${_opus_src}/celt ${_opus_src}/silk ${_opus_src}/silk/fixed ${_opus_src}/src ${_opus_src}/include)
target_compile_definitions(cw_opus PRIVATE OPUS_BUILD FIXED_POINT HAVE_LRINT HAVE_LRINTF VAR_ARRAYS NDEBUG)
target_compile_options(cw_opus PRIVATE -O2 -w)

add_library(cw_lz4 STATIC ${DEPS}/lz4/lib/lz4.c ${DEPS}/lz4/lib/lz4frame.c ${DEPS}/lz4/lib/lz4hc.c ${DEPS}/lz4/lib/xxhash.c)
target_include_directories(cw_lz4 PUBLIC ${DEPS}/lz4/lib)
target_compile_definitions(cw_lz4 PRIVATE XXH_NAMESPACE=CW_LZ4_)
target_compile_options(cw_lz4 PRIVATE -O2 -w)

# from here, the engine's tools/cwpack/CMakeLists.txt
set(_bu ${DEPS}/basis_universal)
set(_bu_enc backend basis_file comp enc etc frontend gpu_texture pvrtc1_4 resampler resample_filters ssim
    uastc_enc bc7e_scalar dds_export bc7enc kernels_sse bc15_spmd bc15_spmd_sse opencl uastc_hdr_4x4_enc
    astc_hdr_6x6_enc astc_hdr_common astc_ldr_common astc_ldr_encode astc_ldr_fencode xbc7_encode tinyexr)
list(TRANSFORM _bu_enc PREPEND ${_bu}/encoder/basisu_)
list(TRANSFORM _bu_enc APPEND .cpp)
add_library(cw_basisu_encoder STATIC ${_bu_enc} ${_bu}/encoder/jpgd.cpp ${_bu}/encoder/pvpngreader.cpp
  ${_bu}/encoder/3rdparty/android_astc_decomp.cpp ${_bu}/transcoder/basisu_transcoder.cpp ${_bu}/zstd/zstd.c)
target_include_directories(cw_basisu_encoder PUBLIC ${_bu}/encoder ${_bu}/transcoder PRIVATE ${_bu}/zstd)
target_compile_definitions(cw_basisu_encoder PUBLIC BASISU_SUPPORT_SSE=0 BASISU_SUPPORT_OPENCL=0 BASISU_SUPPORT_ASTCENC=0)
target_compile_options(cw_basisu_encoder PRIVATE -O2 -w -fno-strict-aliasing)
target_link_libraries(cw_basisu_encoder PUBLIC Threads::Threads)

file(GLOB _core ${E}/src/core/*.c)
add_library(cw_toolcore STATIC ${_core} ${E}/src/resource/json.c ${E}/src/l10n/catalog.c
  ${E}/src/resource/gltf_doc.c ${E}/src/resource/uid.c
  ${E}/src/anim/ik.c ${E}/src/anim/quat.c ${E}/src/anim/retarget.c)
target_include_directories(cw_toolcore PUBLIC ${E}/include ${E}/src/resource ${E}/src/l10n ${T3}/include)
target_link_libraries(cw_toolcore PUBLIC meshoptimizer m Threads::Threads)

set(_cwp ${E}/tools/cwpack)
# every C and C++ file of the tool (an engine release that adds an importer or an encoder adds a file here: 0.118.0
# added layer_enc.cpp, the terrain layers' BC7 chains)
file(GLOB _cwp_c ${_cwp}/*.c ${_cwp}/*.cpp)
list(FILTER _cwp_c EXCLUDE REGEX "basis_stub\\.c$") # the cart build's stand-in for the encoder
add_executable(cwpack ${_cwp_c})
target_include_directories(cwpack PRIVATE ${_cwp} ${DEPS}/meshoptimizer/extern ${_bu}/zstd ${T3}/include)
target_link_libraries(cwpack PRIVATE cw_toolcore cw_lz4 cw_basisu_encoder three cw_opus cw_ogg cw_miniaudio m)

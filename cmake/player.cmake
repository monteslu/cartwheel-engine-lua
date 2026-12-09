# The Lua player: the engine, Lua 5.4.7 with the runtime JIT (deps/lua-wasm-jit,
# fetched and patched by scripts/lib.sh) and the bindings (player/).
#
#   cwl_add_game(<name> PACK <roots.txt> [PROGRAMS <table.txt>...] [DEFINES <def>...])
#
# makes the cart <name>.wasc (and, natively, the executable <name>): the player
# with the pack's files, main.lua among them. Every game links the same player
# objects: only the pack differs.
get_filename_component(CWL_ROOT "${CMAKE_CURRENT_LIST_DIR}/.." ABSOLUTE)
set(CWL_LUA ${CWL_ROOT}/deps/lua-wasm-jit)
if(NOT EXISTS ${CWL_LUA}/runtime/jit/ljit.c)
  message(FATAL_ERROR "deps/lua-wasm-jit is missing: run ./build.sh (it fetches and patches it)")
endif()
option(CWL_JIT "the runtime JIT (OFF: a player without it, the plain interpreter)" ON)
option(CWL_JIT_OFF "the JIT compiled in but switched off (a control build)" OFF)
# A release cart packs its .lua files as bytecode (tools/luac.mjs: the game starts without parsing them); a dev
# cart packs the source. -DCWL_BYTECODE=ON|OFF says otherwise.
if(CW_CART AND NOT CW_CART_DEV)
  option(CWL_BYTECODE "pack the .lua files as bytecode" ON)
else()
  option(CWL_BYTECODE "pack the .lua files as bytecode" OFF)
endif()
set(CWL_LUAC "${CWL_ROOT}/build/tools/luac.wasm" CACHE FILEPATH "the bytecode compiler (./build.sh makes it)")
option(CWL_SLOW_KEYS "struct fields read through lua_getfield instead of interned keys (the benchmark gate's control build)" OFF)

# core + the libraries a game can have: no io, os or package (a cart has no
# files of its own, no clock and no dynamic loading; require reads the pack)
set(_cwl_core lapi lcode lctype ldebug ldo ldump lfunc lgc llex lmem lobject lopcodes lparser lstate lstring
              ltable ltm lundump lvm lzio lauxlib lbaselib lcorolib ldblib lmathlib lstrlib ltablib lutf8lib)
set(_cwl_src "")
foreach(_f ${_cwl_core})
  list(APPEND _cwl_src ${CWL_LUA}/vendor/lua/src/${_f}.c)
endforeach()
if(CWL_JIT)
  list(APPEND _cwl_src ${CWL_LUA}/runtime/jit/ljit.c)
endif()
add_library(cwl_lua STATIC ${_cwl_src})
target_include_directories(cwl_lua PUBLIC ${CWL_LUA}/vendor/lua/src ${CWL_LUA}/runtime/jit ${CWL_ROOT}/player)
target_compile_options(cwl_lua PRIVATE -include ${CWL_ROOT}/player/luacart.h -ffp-contract=off -fno-fast-math
  -Wno-unused-function -Wno-unused-variable -Wno-unused-but-set-variable -Wno-deprecated-declarations)
if(CWL_JIT)
  target_compile_definitions(cwl_lua PUBLIC LJIT)
endif()
if(CW_CART)
  # a cart's memory is shared (wasi-threads): the JIT's modules import it as shared
  target_compile_definitions(cwl_lua PRIVATE LUAJ_SHARED_MEMORY)
  # Lua's errors are longjmp: wasm exception handling, through wasi-sdk's libsetjmp
  # (never as ThinLTO bitcode: the link-time code generator does not lower setjmp, and an error then leaves the
  # cart as an uncaught exception)
  target_compile_options(cwl_lua PRIVATE -mllvm -wasm-enable-sjlj -fno-lto)
endif()

# the bindings: the idioms and the hand-written ones (player/bind.c) and the generated ones (player/gen/, written by
# tools/gen-bindings.mjs and checked in), compiled once and linked into every game
include(${CWL_ROOT}/player/gen/sources.cmake)
add_library(cwl_bind STATIC ${CWL_ROOT}/player/bind.c ${CWL_GEN_SOURCES})
target_include_directories(cwl_bind PUBLIC ${CWL_ROOT}/player)
target_link_libraries(cwl_bind PUBLIC cwl_lua)
if(CW_CART)
  target_link_libraries(cwl_bind PRIVATE cartwheel)
else()
  target_link_libraries(cwl_bind PRIVATE cartwheel_main)
endif()
target_compile_options(cwl_bind PRIVATE -Wall -Wextra -Werror -Wno-missing-field-initializers -Wno-unused-parameter)
if(CWL_SLOW_KEYS)
  target_compile_definitions(cwl_bind PRIVATE CWL_SLOW_KEYS=1)
endif()

# the helpers compiled code calls back into: the host links JIT modules against these exports
set(_cwl_exports "")
if(CWL_JIT)
  file(STRINGS ${CWL_LUA}/runtime/jit/ljit.c _cwl_lines REGEX "^JIT_EXPORT .*luaJ_h_[a-z0-9_]+ *\\(")
  foreach(_l ${_cwl_lines})
    string(REGEX MATCH "luaJ_h_[a-z0-9_]+" _n "${_l}")
    list(APPEND _cwl_exports -Wl,--export=${_n})
  endforeach()
endif()

# The pack's manifest with its .lua files compiled: a directory in the build tree that mirrors the manifest's
# (links to everything in it but the .lua files, which are bytecode there under the same names).
function(_cwl_bytecode_pack name manifest out_manifest)
  if(NOT EXISTS ${CWL_LUAC})
    message(FATAL_ERROR "no ${CWL_LUAC}: run ./build.sh (it builds the bytecode compiler), or pass -DCWL_BYTECODE=OFF")
  endif()
  get_filename_component(_dir "${manifest}" DIRECTORY)
  get_filename_component(_file "${manifest}" NAME)
  set(_stage ${CMAKE_CURRENT_BINARY_DIR}/lua/${name})
  file(MAKE_DIRECTORY ${_stage})
  file(GLOB _entries RELATIVE ${_dir} ${_dir}/* ${_dir}/.cwcache)
  foreach(_e ${_entries})
    if(NOT _e MATCHES "\\.lua$" AND NOT _e MATCHES "^(build[^/]*|out|tests|CMakeLists.txt)$" AND NOT EXISTS ${_stage}/${_e})
      file(CREATE_LINK ${_dir}/${_e} ${_stage}/${_e} SYMBOLIC)
    endif()
  endforeach()
  file(REMOVE ${_stage}/${_file}) # the manifest itself is a copy: the pack's paths are relative to it
  configure_file(${manifest} ${_stage}/${_file} COPYONLY)
  file(STRINGS ${manifest} _roots)
  set(_lua "")
  set(_src "")
  set(_out "")
  foreach(_r ${_roots})
    if(_r MATCHES "\\.lua$")
      list(APPEND _lua ${_r})
      list(APPEND _src ${_dir}/${_r})
      list(APPEND _out ${_stage}/${_r})
    endif()
  endforeach()
  add_custom_command(OUTPUT ${_out}
    COMMAND node ${CWL_ROOT}/tools/luac.mjs --luac ${CWL_LUAC} --root ${_dir} --out ${_stage} ${_lua}
    DEPENDS ${_src} ${CWL_LUAC} ${CWL_ROOT}/tools/luac.mjs COMMENT "luac ${name}" VERBATIM)
  add_custom_target(${name}_luac DEPENDS ${_out})
  set(${out_manifest} ${_stage}/${_file} PARENT_SCOPE)
endfunction()

function(cwl_add_game name)
  cmake_parse_arguments(G "" "PACK" "PROGRAMS;DEFINES" ${ARGN})
  if(CWL_BYTECODE)
    _cwl_bytecode_pack(${name} ${G_PACK} G_PACK)
  endif()
  set(_progs "")
  if(G_PROGRAMS)
    set(_progs PROGRAMS ${G_PROGRAMS})
  endif()
  cw_add_app(${name} SOURCES ${CWL_ROOT}/player/main.c ${CWL_ROOT}/player/nodetype.c ${CWL_ROOT}/player/overlay.c
             PACK ${G_PACK} ${_progs})
  if(CWL_BYTECODE)
    add_dependencies(${name}_pack ${name}_luac)
  endif()
  target_link_libraries(${name} PRIVATE cwl_bind cwl_lua)
  target_compile_options(${name} PRIVATE -Wall -Wextra -Werror -Wno-missing-field-initializers)
  target_compile_definitions(${name} PRIVATE ${G_DEFINES})
  if(CW_CART AND NOT CW_CART_DEV)
    target_compile_definitions(${name} PRIVATE CWL_DEV=0) # a release cart: errors go to the log, not onto the screen
  endif()
  if(CWL_JIT_OFF)
    target_compile_definitions(${name} PRIVATE CWL_JIT_OFF=1)
  endif()
  if(CW_CART)
    target_link_options(${name} PRIVATE -lsetjmp)
    if(CWL_JIT)
      # the function table the host installs compiled functions into
      target_link_options(${name} PRIVATE -Wl,--export-table -Wl,--growable-table ${_cwl_exports})
    endif()
  endif()
endfunction()

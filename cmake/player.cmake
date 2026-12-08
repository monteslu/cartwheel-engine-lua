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

# the helpers compiled code calls back into: the host links JIT modules against these exports
set(_cwl_exports "")
if(CWL_JIT)
  file(STRINGS ${CWL_LUA}/runtime/jit/ljit.c _cwl_lines REGEX "^JIT_EXPORT .*luaJ_h_[a-z0-9_]+ *\\(")
  foreach(_l ${_cwl_lines})
    string(REGEX MATCH "luaJ_h_[a-z0-9_]+" _n "${_l}")
    list(APPEND _cwl_exports -Wl,--export=${_n})
  endforeach()
endif()

function(cwl_add_game name)
  cmake_parse_arguments(G "" "PACK" "PROGRAMS;DEFINES" ${ARGN})
  set(_progs "")
  if(G_PROGRAMS)
    set(_progs PROGRAMS ${G_PROGRAMS})
  endif()
  cw_add_app(${name} SOURCES ${CWL_ROOT}/player/main.c ${CWL_ROOT}/player/bind.c PACK ${G_PACK} ${_progs})
  target_link_libraries(${name} PRIVATE cwl_lua)
  target_compile_options(${name} PRIVATE -Wall -Wextra -Werror -Wno-missing-field-initializers)
  target_compile_definitions(${name} PRIVATE ${G_DEFINES})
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

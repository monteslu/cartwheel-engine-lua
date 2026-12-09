# The Lua player: the engine, Lua 5.4.7 with the runtime JIT (deps/lua-wasm-jit,
# fetched and patched by scripts/lib.sh) and the bindings (player/).
#
#   cwl_add_game(<name> PACK <roots.txt> [PROGRAMS <table.txt>...] [DEFINES <def>...])
#
# makes the cart <name>.wasc (and, natively, the executable <name>): the player
# with the pack's files, main.lua among them. Every game links the same player
# objects: only the pack differs, and tools/pack.mjs puts any game's pack onto a
# built player with no link at all.
#
# The player brings the programs three.c draws materials with (player/programs.c):
# every program table the engine release ships (deps/cartwheel-engine-tables) and
# the starter game's, and in a cart three.c's runtime builder for a state none of
# them has (deps/three.c-src with patches/three.c, quickjs-ng, three.js r187 and the
# engine's own shading parts embedded). -DCWL_FULL_PLAYER=OFF leaves both out: the
# game's own PROGRAMS (or the directory's CW_PROGRAMS) then, as a C game has them.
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
option(CWL_FULL_PLAYER "the prebuilt player's programs: every program table of the engine release, and in a cart the runtime builder for states none has (OFF: the game's own PROGRAMS only, as a C game; what the benchmarks and controls build)" ON)
option(CWL_PLAYER_TABLES "the engine release's program tables in the player (OFF with CWL_FULL_PLAYER on: the runtime builder alone makes every program, a test build that shows what the builder draws)" ON)
option(CWL_BUILDER "three.c's runtime program builder in the cart (OFF with CWL_FULL_PLAYER on: the tables only, so a state none has is not drawn)" ON)
option(CWL_SLOW_KEYS "struct fields read through lua_getfield instead of interned keys (the benchmark gate's control build)" OFF)
option(CWL_GC_GEN "the generational collector from the start (OFF: incremental; lua_gc gen|inc switches a running game)" OFF)
option(CWL_GC_COUNT_STACK "the Lua stack's growth counted as a frame's allocation (a control build: a collector step every frame after any frame that allocated)" OFF)
option(CWL_SIGNALS_KEEP "never release a signal callback's function (a control build: the leak the release fixes)" OFF)
option(CWL_ARENA "Lua's memory in a private arena, so its addresses repeat run to run (OFF: the cart's shared heap, a control build)" ON)
set(CWL_ARENA_MB 32 CACHE STRING "the arena's size, megabytes (static memory in the cart; past it Lua takes pieces of the cart's heap)")
set(CWL_SEARCH_SRC "" CACHE FILEPATH "an engine src/core/search.c tried before its release, compiled into the player in place of the SDK library's (with CWL_SEARCH_INC, the include directory that holds its cartwheel/search.h): for timing an engine change to the search in a cart")
set(CWL_SEARCH_INC "" CACHE PATH "the include directory of CWL_SEARCH_SRC's engine (only its cartwheel/search.h is taken)")
set(CWL_JIT_CONTROL "" CACHE STRING "a deliberately wrong JIT, for checks that must fail: 3 or 4 inline math.fround without its rounding (in specialized or in generic code), 5 shifts right by a register with the sign, 6 runs an integer for loop once too often, 7 ANDs as OR in specialized code")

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
  if(CWL_JIT_CONTROL)
    target_compile_definitions(cwl_lua PRIVATE LUAJ_CONTROL_MISCOMPILE=${CWL_JIT_CONTROL})
  endif()
endif()
if(CW_CART)
  # a cart's memory is shared (wasi-threads): the JIT's modules import it as shared
  target_compile_definitions(cwl_lua PRIVATE LUAJ_SHARED_MEMORY)
  # Lua's errors are longjmp: wasm exception handling, through wasi-sdk's libsetjmp
  # (never as ThinLTO bitcode: the link-time code generator does not lower setjmp, and an error then leaves the
  # cart as an uncaught exception)
  target_compile_options(cwl_lua PRIVATE -mllvm -wasm-enable-sjlj -fno-lto)
endif()

# the bindings: the idioms and the hand-written ones (player/bind.c; player/search.c, the game-tree search) and the generated ones (player/gen/, written by
# tools/gen-bindings.mjs and checked in), compiled once and linked into every game
include(${CWL_ROOT}/player/gen/sources.cmake)
add_library(cwl_bind STATIC ${CWL_ROOT}/player/bind.c ${CWL_ROOT}/player/search.c ${CWL_GEN_SOURCES})
target_include_directories(cwl_bind PUBLIC ${CWL_ROOT}/player)
target_link_libraries(cwl_bind PUBLIC cwl_lua)
if(CW_CART)
  target_link_libraries(cwl_bind PRIVATE cartwheel)
else()
  target_link_libraries(cwl_bind PRIVATE cartwheel_main)
endif()
target_compile_options(cwl_bind PRIVATE -Wall -Wextra -Werror -Wno-missing-field-initializers -Wno-unused-parameter)
if(CWL_SEARCH_SRC)
  # the search of another engine commit: its search.c among the sources of each target the player is linked into
  # (_cwl_player_setup: an object on the link line is taken before any library's, so the SDK library's own search
  # is never pulled in), and its search.h alone ahead of the SDK's headers
  if(NOT EXISTS "${CWL_SEARCH_INC}/cartwheel/search.h")
    message(FATAL_ERROR "CWL_SEARCH_SRC needs CWL_SEARCH_INC: the directory that holds that engine's cartwheel/search.h")
  endif()
  # (its includes of the headers beside it point at the SDK's, since it stands alone here)
  file(READ "${CWL_SEARCH_INC}/cartwheel/search.h" _cwl_search_h)
  string(REGEX REPLACE "#include \"([a-z_0-9]+\\.h)\"" "#include \"cartwheel/\\1\"" _cwl_search_h "${_cwl_search_h}")
  cw__write_if_changed("${CMAKE_BINARY_DIR}/cwl_search_inc/cartwheel/search.h" "${_cwl_search_h}")
  target_include_directories(cwl_bind BEFORE PRIVATE "${CMAKE_BINARY_DIR}/cwl_search_inc")
endif()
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

# ── the prebuilt player's programs ──────────────────────────────────────
set(_cwl_player_objs "")
set(_cwl_player_libs "")
if(CWL_FULL_PLAYER)
  set(CWL_ENGINE_TABLES ${CWL_ROOT}/deps/cartwheel-engine-tables)
  if(NOT EXISTS ${CWL_ENGINE_TABLES}/samples/programs/cw_samples.txt)
    message(FATAL_ERROR "deps/cartwheel-engine-tables is missing: run ./build.sh (it fetches the engine's program tables)")
  endif()
  # the tables of what the engine ships to start from and learn from: samples, the game, the editor's templates, the
  # tutorial project (not its tests' tables, nor the editor's own; the engine's cw_engine table is in its library)
  file(GLOB _cwl_manifests ${CWL_ENGINE_TABLES}/samples/programs/*.txt ${CWL_ENGINE_TABLES}/samples/*/programs/*.txt
       ${CWL_ENGINE_TABLES}/games/*/programs/*.txt ${CWL_ENGINE_TABLES}/editor/templates/*/programs/*.txt
       ${CWL_ENGINE_TABLES}/docs/tutorials/*/project/programs/*.txt)
  list(SORT _cwl_manifests)
  # (not a sample's table that names shading parts of its own, "# extend: ../shaders/x.mjs": those programs draw with
  # code that lives in the sample)
  set(_cwl_kept "")
  foreach(_m ${_cwl_manifests})
    file(STRINGS ${_m} _own REGEX "^#[ \t]*extend:")
    if(NOT _own)
      list(APPEND _cwl_kept ${_m})
    endif()
  endforeach()
  set(_cwl_manifests ${_cwl_kept})
  if(NOT CWL_PLAYER_TABLES)
    set(_cwl_manifests "")
  endif()
  # first, so its programs win a tie: the starter game's, generated for this release (./build.sh hands the same table
  # to the C build it is measured against)
  # (and after it the tables of this repository's other games that have a C build beside the Lua one: the same
  # programs on both sides of a comparison, and none built while a check or a timing runs)
  if(CWL_PLAYER_TABLES)
    list(PREPEND _cwl_manifests ${CWL_ROOT}/examples/pirates-c/programs/pirates.txt)
    list(PREPEND _cwl_manifests ${CWL_ROOT}/examples/lanterntrail/programs/game.txt)
    # (and after it the table of Tramontane, the board game with a C build beside the Lua one: the same programs on
    # both sides of a comparison, and none built while a check or a timing runs)
    list(APPEND _cwl_manifests ${CWL_ROOT}/examples/tramontane-c/programs/tramontane.txt)
  endif()
  set(_cwl_ext "")
  set(_cwl_gl "")
  set(_cwl_wgpu "")
  foreach(_m ${_cwl_manifests})
    cw_program_table(${_m} _t)
    list(APPEND _cwl_player_libs cwprog_${_t})
    string(APPEND _cwl_ext "extern const struct t3_gen_table ${_t}_gl, ${_t}_wgpu;\n")
    string(APPEND _cwl_gl "  &${_t}_gl,\n")
    string(APPEND _cwl_wgpu "  &${_t}_wgpu,\n")
  endforeach()
  list(LENGTH _cwl_manifests _cwl_n)
  set(_cwl_tables_c ${CMAKE_BINARY_DIR}/cwl_tables.c)
  cw__write_if_changed(${_cwl_tables_c} "/* GENERATED by cmake/player.cmake: the program tables the player merges (player/programs.c). */\nstruct t3_gen_table;\n${_cwl_ext}const struct t3_gen_table *const cwl_tables_gl[] = {\n${_cwl_gl}  0 };\nconst struct t3_gen_table *const cwl_tables_wgpu[] = {\n${_cwl_wgpu}  0 };\nconst int cwl_n_tables = ${_cwl_n};\n")
  add_library(cwl_programs OBJECT ${CWL_ROOT}/player/programs.c ${_cwl_tables_c})
  target_include_directories(cwl_programs PRIVATE ${CWL_ROOT}/player ${CW_THREE_DIR}/src)
  target_link_libraries(cwl_programs PRIVATE cwl_lua)
  if(CW_CART)
    target_link_libraries(cwl_programs PRIVATE cartwheel)
  else()
    target_link_libraries(cwl_programs PRIVATE cartwheel_main)
  endif()
  target_compile_options(cwl_programs PRIVATE -Wall -Wextra -Werror)
  list(APPEND _cwl_player_objs $<TARGET_OBJECTS:cwl_programs>)

  if(CWL_BUILDER AND CW_CART)
    # three.c's runtime builder. The SDK's three.c library is built without it, so the player compiles three.c's
    # renderer again from the same source at the engine's pin, with the builder on, beside the builder itself; given
    # to the link as objects, they are taken in place of the library's renderer (same file, same flags as the engine's
    # cmake/deps.cmake gives it, plus T3_BUILDER). patches/three.c: the engine's shading parts load at run time, a
    # built state is drawn without being listed as missing, and the player's hook times each build.
    set(CWL_T3 ${CWL_ROOT}/deps/three.c-src)
    set(CWL_QJS ${CWL_ROOT}/deps/quickjs)
    set(CWL_THREEJS ${CWL_ROOT}/deps/three.js)
    if(NOT EXISTS ${CWL_T3}/src/builder.c OR NOT EXISTS ${CWL_QJS}/quickjs.c OR NOT EXISTS ${CWL_THREEJS}/build/three.webgpu.js)
      message(FATAL_ERROR "deps/three.c-src, deps/quickjs or deps/three.js is missing: run ./build.sh (it fetches and patches them)")
    endif()
    file(STRINGS ${CWL_T3}/include/three.h _cwl_t3v REGEX "^#define T3_VERSION ")
    file(STRINGS ${CW_THREE_DIR}/include/three.h _cwl_sdkv REGEX "^#define T3_VERSION ")
    if(NOT _cwl_t3v STREQUAL _cwl_sdkv)
      message(FATAL_ERROR "deps/three.c-src is not the three.c the engine SDK was built with (${_cwl_t3v} against ${_cwl_sdkv}): move the src:three.c pin in scripts/deps.lock with the SDK's")
    endif()
    # the engine's shading parts (generator extensions) and the helpers they import: the host SDK ships their source
    get_filename_component(_cwl_host_sdk "${CW_CWPACK}/../.." ABSOLUTE)
    file(GLOB _cwl_parts ${_cwl_host_sdk}/src/*/extensions/*.mjs)
    if(NOT _cwl_parts)
      message(FATAL_ERROR "no shading parts under ${_cwl_host_sdk}/src/*/extensions: CW_CWPACK must be the host SDK's bin/cwpack")
    endif()
    list(SORT _cwl_parts)
    set(_cwl_bjs ${CMAKE_BINARY_DIR}/cwl_builder/builder_js.c)
    add_custom_command(OUTPUT ${_cwl_bjs}
      COMMAND ${CMAKE_COMMAND} -E make_directory ${CMAKE_BINARY_DIR}/cwl_builder
      COMMAND node ${CWL_T3}/tools/embed-builder.mjs ${CWL_THREEJS} ${_cwl_bjs} ${_cwl_parts}
      DEPENDS ${CWL_T3}/tools/embed-builder.mjs ${CWL_T3}/tools/builder-entry.mjs ${CWL_T3}/tools/capture-core.mjs
              ${CWL_T3}/tools/mock-gpu.mjs ${CWL_T3}/tools/program-model.mjs ${CWL_T3}/tools/gpu-answers.json
              ${CWL_THREEJS}/build/three.webgpu.js ${CWL_THREEJS}/build/three.core.js ${CWL_THREEJS}/build/three.tsl.js ${_cwl_parts}
      COMMENT "the runtime builder: embedding three.js r187 and the engine's shading parts" VERBATIM)
    add_library(cwl_qjs OBJECT ${CWL_QJS}/dtoa.c ${CWL_QJS}/libregexp.c ${CWL_QJS}/libunicode.c ${CWL_QJS}/quickjs.c)
    target_include_directories(cwl_qjs PUBLIC ${CWL_QJS})
    target_compile_options(cwl_qjs PRIVATE -O2 -w)
    target_compile_definitions(cwl_qjs PRIVATE _GNU_SOURCE)
    add_library(cwl_three OBJECT ${CWL_T3}/src/renderer.c ${CWL_T3}/src/builder.c ${_cwl_bjs})
    target_include_directories(cwl_three PRIVATE ${CWL_T3}/include ${CWL_T3}/src ${CWL_T3}/third_party ${CWL_QJS})
    target_compile_options(cwl_three PRIVATE -O2 -w)
    target_compile_definitions(cwl_three PRIVATE _POSIX_C_SOURCE=200809L NDEBUG T3_TABLE_CORE T3_WASMCART T3_WGPU T3_BUILDER T3_BUILDER_QUIET)
    target_link_libraries(cwl_three PRIVATE cartwheel) # the include directories the engine gives three.c: wasmcart, GLES, the WebGPU kit
    target_compile_definitions(cwl_programs PRIVATE CWL_BUILDER=1)
    list(APPEND _cwl_player_objs $<TARGET_OBJECTS:cwl_three> $<TARGET_OBJECTS:cwl_qjs>)
    # (QuickJS bounds the capture's recursion at 1 MB of stack; cw_add_app gives a cart with the builder 4 MB)
    set(CW_THREE_BUILDER ON)
  endif()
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

# the player's sources and options on a target cw_add_app made
function(_cwl_player_setup name)
  if(CWL_SEARCH_SRC) # the player cart and a game linked alone alike
    target_sources(${name} PRIVATE "${CWL_SEARCH_SRC}")
    target_include_directories(${name} BEFORE PRIVATE "${CMAKE_BINARY_DIR}/cwl_search_inc")
    set_source_files_properties("${CWL_SEARCH_SRC}" PROPERTIES COMPILE_OPTIONS "-Wno-error")
  endif()
  target_link_libraries(${name} PRIVATE cwl_bind cwl_lua)
  target_compile_options(${name} PRIVATE -Wall -Wextra -Werror -Wno-missing-field-initializers)
  if(CWL_FULL_PLAYER)
    target_link_libraries(${name} PRIVATE ${_cwl_player_libs})
    target_compile_definitions(${name} PRIVATE CWL_PLAYER_PROGRAMS=1)
  endif()
  if(CW_CART AND NOT CW_CART_DEV)
    target_compile_definitions(${name} PRIVATE CWL_DEV=0) # a release cart: errors go to the log, not onto the screen
  endif()
  if(CWL_JIT_OFF)
    target_compile_definitions(${name} PRIVATE CWL_JIT_OFF=1)
  endif()
  if(CWL_GC_GEN)
    target_compile_definitions(${name} PRIVATE CWL_GC_GEN=1)
  endif()
  if(CWL_GC_COUNT_STACK)
    target_compile_definitions(${name} PRIVATE CWL_GC_COUNT_STACK=1)
  endif()
  if(CWL_SIGNALS_KEEP)
    target_compile_definitions(${name} PRIVATE CWL_SIGNALS_KEEP=1)
  endif()
  if(CWL_ARENA)
    target_compile_definitions(${name} PRIVATE CWL_ARENA_MB=${CWL_ARENA_MB})
  else()
    target_compile_definitions(${name} PRIVATE CWL_NO_ARENA=1)
  endif()
  if(CW_CART)
    target_link_options(${name} PRIVATE -lsetjmp)
    if(CWL_JIT)
      # the function table the host installs compiled functions into
      target_link_options(${name} PRIVATE -Wl,--export-table -Wl,--growable-table ${_cwl_exports})
    endif()
  endif()
endfunction()
set(_cwl_player_src ${CWL_ROOT}/player/main.c ${CWL_ROOT}/player/nodetype.c ${CWL_ROOT}/player/overlay.c
    ${CWL_ROOT}/player/arena.c ${CWL_ROOT}/player/signals.c)

# The build tree's prebuilt player cart, carts/player.wasc: the player with its own pack (player/boot: a screen that
# says no game is packed). It is the one link of a tree: every game there is packed onto it by tools/pack.mjs, the
# way a released player takes a game. ./build.sh copies it to build/player/ for the tools.
function(_cwl_player)
  if(TARGET player)
    return()
  endif()
  set(CW_PROGRAMS "") # the player registers its own tables (player/programs.c): none through cw_add_app
  cw_add_app(player SOURCES ${_cwl_player_src} ${_cwl_player_objs} PACK ${CWL_ROOT}/player/boot/roots.txt)
  _cwl_player_setup(player)
endfunction()

function(cwl_add_game name)
  cmake_parse_arguments(G "" "PACK" "PROGRAMS;DEFINES" ${ARGN})
  if(CWL_FULL_PLAYER AND CW_CART AND NOT G_DEFINES)
    # the game's files onto the tree's player, with no link: what tools/pack.mjs does for anyone's game
    _cwl_player()
    get_filename_component(_dir "${G_PACK}" DIRECTORY)
    get_filename_component(_roots "${G_PACK}" NAME)
    set(_wasc ${CMAKE_BINARY_DIR}/carts/${name}.wasc)
    set(_mode "")
    if(CWL_BYTECODE)
      if(NOT EXISTS ${CWL_LUAC})
        message(FATAL_ERROR "no ${CWL_LUAC}: run ./build.sh (it builds the bytecode compiler), or pass -DCWL_BYTECODE=OFF")
      endif()
      set(_mode --release --luac ${CWL_LUAC})
    endif()
    file(GLOB _tools ${CWL_ROOT}/tools/pack.mjs ${CWL_ROOT}/tools/luac.mjs ${CWL_ROOT}/tools/lib/archive.mjs
         ${CWL_ROOT}/tools/lib/project.mjs ${CWL_ROOT}/tools/lib/release.mjs)
    add_custom_command(OUTPUT ${_wasc}
      COMMAND node ${CWL_ROOT}/tools/pack.mjs ${_dir} --roots ${_roots} --name ${name} -o ${_wasc}
              --player ${CMAKE_BINARY_DIR}/carts/player.wasc --cwpack ${CW_CWPACK} --work ${CMAKE_BINARY_DIR}/packs/${name}
              --depfile ${CMAKE_BINARY_DIR}/packs/${name}.pack.d -q ${_mode}
      DEPENDS player $<TARGET_FILE:player> ${G_PACK} ${_tools} ${CW_CWPACK}
      DEPFILE ${CMAKE_BINARY_DIR}/packs/${name}.pack.d COMMENT "pack ${name}.wasc" VERBATIM)
    # (<name>_pack, as cw_add_app names a game's pack: packs of one directory share an import cache, and a
    # CMakeLists.txt orders them with add_dependencies(<b>_pack <a>_pack))
    add_custom_target(${name}_pack DEPENDS ${_wasc})
    add_custom_target(${name} ALL DEPENDS ${name}_pack)
    set_property(GLOBAL APPEND PROPERTY CW_CARTS ${name})
    return()
  endif()
  # a player linked for this game alone: a native build, a build without the player's own programs
  # (-DCWL_FULL_PLAYER=OFF: the game's PROGRAMS, as a C game has them), or one with DEFINES
  if(CWL_BYTECODE)
    _cwl_bytecode_pack(${name} ${G_PACK} G_PACK)
  endif()
  set(_progs "")
  if(CWL_FULL_PLAYER)
    set(CW_PROGRAMS "") # the player registers its own tables (player/programs.c): none through cw_add_app
  elseif(G_PROGRAMS)
    set(_progs PROGRAMS ${G_PROGRAMS})
  endif()
  cw_add_app(${name} SOURCES ${_cwl_player_src} ${_cwl_player_objs} PACK ${G_PACK} ${_progs})
  if(CWL_BYTECODE)
    add_dependencies(${name}_pack ${name}_luac)
  endif()
  _cwl_player_setup(${name})
  target_compile_definitions(${name} PRIVATE ${G_DEFINES})
endfunction()

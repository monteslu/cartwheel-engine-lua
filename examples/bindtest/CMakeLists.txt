# The binding test: bindtest (the Lua player with main.lua) and cbindtest (c/main.c, the same calls in C).
# ../../build.sh builds them; tests/bindings.mjs runs both and compares what they answer.
cmake_minimum_required(VERSION 3.20)
project(bindtest C CXX)
find_package(cartwheel REQUIRED CONFIG)
set(CWL_FULL_PLAYER OFF) # these draw next to nothing: no program tables, no builder
include(${CMAKE_CURRENT_SOURCE_DIR}/../../cmake/player.cmake)
cwl_add_game(bindtest PACK ${CMAKE_CURRENT_SOURCE_DIR}/roots.txt)
cw_add_app(cbindtest SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/c/main.c PACK ${CMAKE_CURRENT_SOURCE_DIR}/roots_c.txt)
add_dependencies(cbindtest_pack bindtest_pack)

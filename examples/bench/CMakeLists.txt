# The binding benchmarks: luabench (the Lua player with main.lua) and cbench
# (c/bench.c, the same loops in C). ../../build.sh builds them.
cmake_minimum_required(VERSION 3.20)
project(luabench C CXX)
find_package(cartwheel REQUIRED CONFIG)
set(CWL_FULL_PLAYER OFF) # these draw next to nothing: no program tables, no builder
include(${CMAKE_CURRENT_SOURCE_DIR}/../../cmake/player.cmake)
cwl_add_game(luabench PACK ${CMAKE_CURRENT_SOURCE_DIR}/roots.txt)
# the benches run by themselves and log their results (selfrun.lua): for hosts with no debug channel to ask
cwl_add_game(luabench_self PACK ${CMAKE_CURRENT_SOURCE_DIR}/roots_self.txt)
add_dependencies(luabench_self_pack luabench_pack)
cw_add_app(cbench SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/c/bench.c PACK ${CMAKE_CURRENT_SOURCE_DIR}/roots_c.txt)
add_dependencies(cbench_pack luabench_pack)

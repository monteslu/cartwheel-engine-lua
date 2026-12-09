# Pirates in C: the game's sources as more-cartwheel-examples has them at the commit in ../pirates/assets.lock
# (src/, copied unchanged), built against this repository's engine release, with the pack the Lua port
# (../pirates) uses. What the Lua port is checked and timed against. ../../build.sh builds it. The apps have the
# names the Lua port's have (pirates, pirates_auto), so one set of checks (../pirates/tests) runs either tree.
cmake_minimum_required(VERSION 3.20)
project(pirates_c C CXX)
find_package(cartwheel REQUIRED CONFIG)
set(GAME ${CMAKE_CURRENT_SOURCE_DIR}/../pirates)
set(CW_PROGRAMS ${CMAKE_CURRENT_SOURCE_DIR}/programs/pirates.txt)
cw_add_app(pirates SOURCES src/main.c PACK ${GAME}/roots_c.txt)
target_compile_options(pirates PRIVATE -Wall -Wextra)
# four captains sailed by the game itself, no input (screenshots and cross-host checks)
cw_add_app(pirates_auto SOURCES src/main.c PACK ${GAME}/roots_c.txt)
target_compile_definitions(pirates_auto PRIVATE PIRATES_AUTO=1)
add_dependencies(pirates_auto_pack pirates_pack)
target_compile_options(pirates_auto PRIVATE -Wall -Wextra)
# the same game with its hooks timed and its pieces benchmarked (timed/bench.c includes src/main.c unchanged): what
# the Lua port's time is measured against
cw_add_app(pirates_timed_auto SOURCES timed/bench.c PACK ${GAME}/roots_c.txt)
target_compile_definitions(pirates_timed_auto PRIVATE PIRATES_AUTO=1)
add_dependencies(pirates_timed_auto_pack pirates_auto_pack)

# Pirates in C: the game's sources as more-cartwheel-examples has them at the commit in ../pirates/assets.lock
# (src/, copied unchanged), built against this repository's engine release, with the pack the Lua port
# (../pirates) uses. What the Lua port is checked and timed against. ../../build.sh builds it.
cmake_minimum_required(VERSION 3.20)
project(pirates_c C CXX)
find_package(cartwheel REQUIRED CONFIG)
set(GAME ${CMAKE_CURRENT_SOURCE_DIR}/../pirates)
set(CW_PROGRAMS ${CMAKE_CURRENT_SOURCE_DIR}/programs/pirates.txt)
cw_add_app(pirates_c SOURCES src/main.c PACK ${GAME}/roots_c.txt)
target_compile_options(pirates_c PRIVATE -Wall -Wextra)
# four captains sailed by the game itself, no input (screenshots and cross-host checks)
cw_add_app(pirates_c_auto SOURCES src/main.c PACK ${GAME}/roots_c.txt)
target_compile_definitions(pirates_c_auto PRIVATE PIRATES_AUTO=1)
add_dependencies(pirates_c_auto_pack pirates_c_pack)
target_compile_options(pirates_c_auto PRIVATE -Wall -Wextra)

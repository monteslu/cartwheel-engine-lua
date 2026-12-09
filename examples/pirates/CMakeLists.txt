# Pirates in Lua: a source port of the C game beside it (../pirates-c, more-cartwheel-examples' games/pirates at
# the commit in assets.lock), packed onto the tree's player. ../../build.sh configures and builds it.
cmake_minimum_required(VERSION 3.20)
project(pirates C CXX)
find_package(cartwheel REQUIRED CONFIG)
include(${CMAKE_CURRENT_SOURCE_DIR}/../../cmake/player.cmake)

# the game
cwl_add_game(pirates PACK ${CMAKE_CURRENT_SOURCE_DIR}/roots.txt)
# four captains sailed by the game itself, no input (roots_auto.txt adds auto.lua): what pirates_c_auto is in C
cwl_add_game(pirates_auto PACK ${CMAKE_CURRENT_SOURCE_DIR}/roots_auto.txt)
add_dependencies(pirates_auto_pack pirates_pack) # the packs share an import cache

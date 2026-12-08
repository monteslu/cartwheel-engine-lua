# Lantern Trail in Lua: the player (cmake/player.cmake) with this directory's
# pack. ../../build.sh configures and builds it.
cmake_minimum_required(VERSION 3.20)
project(lanterntrail C CXX)
find_package(cartwheel REQUIRED CONFIG)
include(${CMAKE_CURRENT_SOURCE_DIR}/../../cmake/player.cmake)

set(CW_PROGRAMS ${CMAKE_CURRENT_SOURCE_DIR}/programs/game.txt)
# the game
cwl_add_game(lanterntrail PACK ${CMAKE_CURRENT_SOURCE_DIR}/roots.txt)
# the same game playing itself from its own on-screen cues (screenshots and the
# checks that need play without menus run it): roots_auto.txt adds autopilot.lua
cwl_add_game(lanterntrail_auto PACK ${CMAKE_CURRENT_SOURCE_DIR}/roots_auto.txt)
add_dependencies(lanterntrail_auto_pack lanterntrail_pack) # the packs share an import cache
# a control for the measurements: the autopilot game making garbage every tick (alloc_control.lua)
cwl_add_game(lanterntrail_alloc_auto PACK ${CMAKE_CURRENT_SOURCE_DIR}/roots_alloc.txt)
add_dependencies(lanterntrail_alloc_auto_pack lanterntrail_auto_pack)

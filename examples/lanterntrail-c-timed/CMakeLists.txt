# The C starter game (deps/cartwheel-starter/src, as fetched) with its hooks timed (wrap.c): what the Lua
# port's time inside its hooks is measured against. ../../build.sh builds it.
cmake_minimum_required(VERSION 3.20)
project(lanterntrail_ctimed C CXX)
find_package(cartwheel REQUIRED CONFIG)
set(STARTER ${CMAKE_CURRENT_SOURCE_DIR}/../../deps/cartwheel-starter)
set(GAME ${CMAKE_CURRENT_SOURCE_DIR}/../lanterntrail)
file(GLOB SRC ${STARTER}/src/*.c)
set(CW_PROGRAMS ${GAME}/programs/game.txt)
cw_add_app(ctimed_auto SOURCES ${SRC} ${CMAKE_CURRENT_SOURCE_DIR}/wrap.c PACK ${STARTER}/roots.txt)
target_compile_definitions(ctimed_auto PRIVATE GAME_AUTOPILOT=1)
set_source_files_properties(${STARTER}/src/main.c PROPERTIES COMPILE_DEFINITIONS cw_scene_app=timed_scene_app)

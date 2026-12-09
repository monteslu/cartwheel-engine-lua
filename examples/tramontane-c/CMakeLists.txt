# Tramontane in C: the board game the Lua port (../tramontane) is a source port of, copied from
# cartwheel-boardgames at the commit SOURCE names, with the board-game kit it is built on (boardkit/).
# ../../build.sh builds it.
#   tramontane_c        the game
#   tramontane_c_auto   the self-playing cart (two computer seats, rematches by itself)
#   tramontane_c_test_rules   the rules tests (native only)
cmake_minimum_required(VERSION 3.20)
project(tramontane_c C CXX)
find_package(cartwheel REQUIRED CONFIG)

set(KIT ${CMAKE_CURRENT_SOURCE_DIR}/boardkit)
set(KIT_RULES ${KIT}/bk_game.c ${KIT}/bk_match.c ${KIT}/bk_pieces.c ${KIT}/bk_cpu.c)
set(KIT_VIEW ${KIT}/bk_view.c ${KIT}/bk_card.c ${KIT}/bk_select.c ${KIT}/bk_tip.c ${KIT}/bk_shell.c
  ${KIT}/bk_contrast.c ${KIT}/bk_audit.c ${KIT}/bk_rules.c)
set(TM_SRC src/main.c src/match.c src/rules.c src/art.c src/sound.c src/tips.c)
set(TM_ASSETS ${CMAKE_CURRENT_SOURCE_DIR}/assets)
set(CW_PROGRAMS ${CMAKE_CURRENT_SOURCE_DIR}/programs/tramontane.txt)

function(tm_add_app name)
  cw_add_app(${name} ${ARGN})
  target_sources(${name} PRIVATE ${KIT_RULES} ${KIT_VIEW})
  target_include_directories(${name} PRIVATE ${CMAKE_CURRENT_SOURCE_DIR} ${CMAKE_CURRENT_SOURCE_DIR}/src)
  # the text audit behind the contrast check (bk_audit.h): every source sees the kit's cw_r2d_text and cw_prompt_text
  target_compile_options(${name} PRIVATE "SHELL:-include ${KIT}/bk_audit.h")
endfunction()

tm_add_app(tramontane_c SOURCES ${TM_SRC} ASSETS ${TM_ASSETS} TITLE "Tramontane")
tm_add_app(tramontane_c_auto SOURCES ${TM_SRC} ASSETS ${TM_ASSETS} TITLE "Tramontane Self-Playing")
target_compile_definitions(tramontane_c_auto PRIVATE TRAMONTANE_AUTO=1)

if(NOT CW_CART)
  add_executable(tramontane_c_test_rules tests/test_rules.c src/rules.c ${KIT_RULES})
  target_include_directories(tramontane_c_test_rules PRIVATE ${CMAKE_CURRENT_SOURCE_DIR} ${CMAKE_CURRENT_SOURCE_DIR}/src)
  target_link_libraries(tramontane_c_test_rules PRIVATE cartwheel m)
endif()

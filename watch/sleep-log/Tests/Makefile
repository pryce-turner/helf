# Host build of the SDK-free parts (SleepPolicy, RecordWriter, ActivityCount,
# SleepConfig, AlarmPolicy). No SDK or ARM toolchain needed:
#   make -C watch/sleep-log/Tests
CXX      ?= g++
CXXFLAGS ?= -std=c++17 -Wall -Wextra -Werror -O1
LIBS     := ../Software/Libs
FIXTURE  := ../../../backend/tests/fixtures/sleep_log_v2.bin
SOURCES  := $(LIBS)/Source/SleepPolicy.cpp $(LIBS)/Source/RecordWriter.cpp \
            $(LIBS)/Source/ActivityCount.cpp $(LIBS)/Source/SleepConfig.cpp \
            $(LIBS)/Source/AlarmPolicy.cpp
HEADERS  := $(wildcard $(LIBS)/Header/*.hpp)

test: build/test_main
	./build/test_main

# Regenerates the fixture Helf's decoder test reads. Commit the result.
fixture: build/test_main
	./build/test_main --fixture $(FIXTURE)

build/test_main: test_main.cpp $(SOURCES) $(HEADERS)
	mkdir -p build
	$(CXX) $(CXXFLAGS) -I$(LIBS)/Header -o $@ test_main.cpp $(SOURCES)

# The watch's activity count as a host program; scripts/train_sleep_model.py
# runs it over the training data (plan 0031 §3).
build/count_cli: count_cli.cpp $(LIBS)/Source/ActivityCount.cpp $(LIBS)/Header/ActivityCount.hpp
	mkdir -p build
	$(CXX) $(CXXFLAGS) -O2 -I$(LIBS)/Header -o $@ count_cli.cpp $(LIBS)/Source/ActivityCount.cpp

clean:
	rm -rf build

.PHONY: test fixture clean

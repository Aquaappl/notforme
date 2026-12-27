/* SPDX-License-Identifier: MIT */
#pragma once
#include "tjsString.h"

void NovelEvent(const char *kind, const ttstr &text = ttstr());
void NovelEventOnce(const char *kind, bool &sent);
void NovelLoadPlugin(const ttstr &name);
void NovelPresented();
void NovelPrepareScripts();
void NovelAfterScript();

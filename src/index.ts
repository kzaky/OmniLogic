// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Khaled Zaky

import { API, PlatformPluginConstructor } from 'homebridge';
import { PLATFORM_NAME } from './settings';
import { OmniLogicPlatform } from './platform';

export = (api: API): void => {
  api.registerPlatform(PLATFORM_NAME, OmniLogicPlatform as unknown as PlatformPluginConstructor);
};

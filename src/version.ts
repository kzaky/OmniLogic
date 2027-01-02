// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Khaled Zaky

import { readFileSync } from 'node:fs';
import * as path from 'node:path';

export const { version } = JSON.parse(
  readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'),
) as { version: string };

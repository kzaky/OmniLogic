// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Khaled Zaky

/**
 * Light shows by light model. The number sent to the controller means a
 * different show on each model (5 is Emerald on a UCL but Cloud White on a
 * 4.0), so a show must always be looked up for the light it is sent to.
 * Source: python-omnilogic-local, omnitypes.py.
 */
export interface LightShow {
  id: number;
  name: string;
}

const COLORLOGIC_2_5_AND_4_0 = [
  'Voodoo Lounge', 'Deep Blue Sea', 'Afternoon Sky', 'Emerald', 'Sangria',
  'Cloud White', 'Twilight', 'Tranquility', 'Gemstone', 'USA', 'Mardi Gras',
  'Cool Cabaret',
];
const COLORLOGIC_UCL = [
  'Voodoo Lounge', 'Deep Blue Sea', 'Royal Blue', 'Afternoon Sky',
  'Aqua Green', 'Emerald', 'Cloud White', 'Warm Red', 'Flamingo',
  'Vivid Violet', 'Sangria', 'Twilight', 'Tranquility', 'Gemstone', 'USA',
  'Mardi Gras', 'Cool Cabaret',
];
const COLORLOGIC_UCL_V2 = [
  ...COLORLOGIC_UCL,
  'Yellow', 'Orange', 'Gold', 'Mint', 'Teal', 'Burnt Orange', 'Pure White',
  'Crisp White', 'Warm White', 'Bright Yellow',
];
const PENTAIR = [
  'SAm', 'Party', 'Romance', 'Caribbean', 'American', 'California Sunset',
  'Royal', 'Blue', 'Green', 'Red', 'White', 'Magenta',
];
const ZODIAC = [
  'Alpine White', 'Sky Blue', 'Cobalt Blue', 'Caribbean Blue',
  'Spring Green', 'Emerald Green', 'Emerald Rose', 'Magenta', 'Violet',
  'Slow Color Splash', 'Fast Color Splash', 'America the Beautiful',
  'Fat Tuesday', 'Disco Tech',
];

/** What Apple Home's color wheel sends: hue 0-360, saturation 0-100. */
export interface Color {
  hue: number;
  saturation: number;
}

/**
 * How each steady color looks on the wheel, by eye from its name. Moving shows
 * are left out: no color stands for Mardi Gras, so picking one never starts it.
 */
const COLORS: Record<string, [hue: number, saturation: number]> = {
  'Deep Blue Sea': [240, 100], 'Royal Blue': [225, 90], 'Afternoon Sky': [200, 60],
  'Aqua Green': [165, 85], Emerald: [130, 100], 'Cloud White': [0, 0],
  'Warm Red': [0, 100], Flamingo: [340, 65], 'Vivid Violet': [280, 100],
  Sangria: [325, 100], Yellow: [57, 85], Orange: [30, 100], Gold: [46, 90],
  Mint: [150, 45], Teal: [180, 100], 'Burnt Orange': [18, 100],
  'Pure White': [0, 0], 'Crisp White': [210, 8], 'Warm White': [35, 30],
  'Bright Yellow': [60, 100],
  Blue: [240, 100], Green: [120, 100], Red: [0, 100], White: [0, 0],
  Magenta: [300, 100],
  'Alpine White': [0, 0], 'Sky Blue': [200, 60], 'Cobalt Blue': [230, 100],
  'Caribbean Blue': [190, 80], 'Spring Green': [100, 75],
  'Emerald Green': [135, 100], 'Emerald Rose': [335, 60], Violet: [275, 100],
};
const NEARLY_WHITE = 12;

/** The show's color, or undefined for a moving show. */
export function colorOf(show: LightShow | undefined): Color | undefined {
  const c = show && COLORS[show.name];
  return c && { hue: c[0], saturation: c[1] };
}

/** The steady color closest to `wanted`; undefined if the light has none. */
export function closestColor(wanted: Color, shows: LightShow[]): LightShow | undefined {
  const point = ({ hue, saturation }: Color) => {
    const angle = (hue * Math.PI) / 180;
    return [saturation * Math.cos(angle), saturation * Math.sin(angle)];
  };
  const [x, y] = point(wanted);
  let best: { show: LightShow; distance: number } | undefined;
  for (const show of shows) {
    const color = colorOf(show);
    if (!color) continue;
    // Pale pink is closer to white than to any pink, but isn't white.
    if (wanted.saturation > NEARLY_WHITE && color.saturation <= NEARLY_WHITE) continue;
    const [a, b] = point(color);
    const distance = Math.hypot(a - x, b - y);
    if (!best || distance < best.distance) best = { show, distance };
  }
  return best?.show;
}

/** Every show the light can play; empty when the model is not known. */
export function showsForLight(type: string | undefined, v2: boolean): LightShow[] {
  return namesFor(type, v2).map((name, id) => ({ id, name }));
}

/** Saved shows that none of these lights can play. */
export function unavailableShows(
  saved: string[],
  lights: { type?: string; v2?: boolean }[],
): string[] {
  const known = new Set(lights.flatMap((l) => showsForLight(l.type, !!l.v2)).map((s) => s.name));
  return saved.filter((name) => !known.has(name));
}

function namesFor(type: string | undefined, v2: boolean): string[] {
  switch (type) {
    case 'COLOR_LOGIC_2_5':
    case 'COLOR_LOGIC_4_0':
      return COLORLOGIC_2_5_AND_4_0;
    case 'COLOR_LOGIC_UCL':
      return v2 ? COLORLOGIC_UCL_V2 : COLORLOGIC_UCL;
    case 'CL_P_COLOR':
      return PENTAIR;
    case 'CL_Z_COLOR':
      return ZODIAC;
    default:
      return [];
  }
}

/** Every show name on any model, for the settings screen. */
export const ALL_SHOW_NAMES = [
  ...new Set([...COLORLOGIC_UCL_V2, ...PENTAIR, ...ZODIAC]),
];

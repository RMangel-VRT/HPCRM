import type { RevenueType } from "@shared/estimateSetup";

/** Type is a shade of the trade colour, never its own hue: the colour mixed with white. */
const TYPE_SHADE: Record<RevenueType, number> = { contract: 100, labor: 100, materials: 58, equipment: 32, all_in: 80, fee: 100 };

export const typeShade = (colorVar: string, type: RevenueType) => `color-mix(in srgb, ${colorVar} ${TYPE_SHADE[type]}%, white)`;

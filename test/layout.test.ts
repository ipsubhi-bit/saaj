import { expect, it } from "vitest";
import { pickLayout } from "../src/web/layout";
it.each([
  ["iPhone", 393, 852, "flat", "stack", false], ["iPhone turned", 852, 393, "flat", "split", true], ["Pixel", 412, 892, "flat", "stack", false],
  ["Duo outer", 466, 678, "flat", "stack", true], ["Duo outer turned", 678, 466, "flat", "split", true], ["Duo inner", 890, 626, "flat", "split", true],
  ["Duo inner turned", 626, 890, "flat", "stack", false], ["Duo book", 890, 626, "book", "split", true], ["Duo laptop", 626, 890, "table", "stack", false], ["Windows", 1360, 850, "flat", "desk", false],
] as const)("%s", (_n, w, h, fold, layout, rail) => expect(pickLayout(w, h, fold)).toEqual({ layout, rail }));

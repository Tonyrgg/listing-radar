import { z } from "zod";

const text = z.string().trim().max(200).refine(value => !/[\u0000-\u001f\u007f]/.test(value), "Usa un nome su una sola riga").default("");
const sisterSearchPair = z.object({ searchText: text, resultName: text }).strict();
export const sisterStreetSettingsSchema = sisterSearchPair.extend({
  additionalSearches: z.array(sisterSearchPair.refine(pair => pair.searchText && pair.resultName,
    "Inserisci parola chiave e voce SISTER per ogni riga")).max(12).optional(),
}).strict();
export type SisterStreetSettings = z.infer<typeof sisterStreetSettingsSchema>;

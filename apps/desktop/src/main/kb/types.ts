/** main 侧共享的小类型（避免循环 import）。 */
import type { KbSearchResult } from "@agri/domain";

export type { KbSearchResult as KbSearchResultLike };

import type { DatabaseSync } from "node:sqlite";
export interface Db {
  raw: DatabaseSync;
  close(): void;
}

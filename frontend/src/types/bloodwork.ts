/** Bloodwork imported from lab CSV exports (plan 0035). */

export interface BloodworkConflict {
  date: string;
  marker: string;
  held: number | string | null;
  uploaded: number | string | null;
}

/** What one upload did. Uploading the same export again is the normal case
 *  and writes nothing: `files_already_held` and `duplicates` say so. */
export interface BloodworkImportResult {
  files_found: number;
  files_imported: number;
  files_already_held: number;
  results_written: number;
  duplicates: number;
  tests: string[];
  new_markers: string[];
  /** Held results that an upload disagreed with. The held value is kept. */
  conflicts: BloodworkConflict[];
  errors: string[];
}

export interface BloodworkResult {
  metric: string;
  marker: string;
  value: number | null;
  /** Censored or non-numeric: "<0.5" (with value 0.5). */
  text_value: string | null;
  unit: string | null;
  ref_low: number | null;
  ref_high: number | null;
  reference_range: string | null;
  /** As the lab reported it: optimal, average, outOfRange ... */
  status: string | null;
}

export interface BloodworkTest {
  date: string;
  results: BloodworkResult[];
}

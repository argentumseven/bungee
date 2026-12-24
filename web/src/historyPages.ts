/** A history lookup covers its whole time range. The server answers in pages, newest first, so
 *  showing only the first page hides every earlier movement behind a few hours of standing still. */
export type HistoryPage<T> = { records: T[]; next_before: number | null };
/** The most the server returns for one request. */
export const PAGE_SIZE = 1000;
/** One load stops here, so years of history cannot exhaust the browser. At one fix a minute this is a week. */
export const MAX_RECORDS = 10000;

/** Loads pages until the range is complete or the bound is reached; `next_before` is null only when nothing is
 *  left. If a later page fails, the pages already read are returned with the error. */
export async function loadPages<T>(
  fetchPage: (before: number | null) => Promise<HistoryPage<T>>,
  before: number | null = null,
  onProgress?: (loaded: number) => void,
): Promise<HistoryPage<T> & { failed?: Error }> {
  const records: T[] = [];
  do {
    try {
      const page = await fetchPage(before);
      records.push(...page.records);
      before = page.next_before;
      onProgress?.(records.length);
    } catch (error) {
      if (!records.length) throw error;
      return { records, next_before: before, failed: error as Error };
    }
  } while (before !== null && records.length < MAX_RECORDS);
  return { records, next_before: before };
}

/** Puts a freshly read newest page in front of the older rows already loaded. Null when the two do not
 *  meet, which means rows between them would be missing and the range has to be read again. */
export function mergeNewest<T>(loaded: HistoryPage<T>, newest: HistoryPage<T>, key: (record: T) => number): HistoryPage<T> | null {
  const oldest = newest.next_before;
  if (oldest === null) return newest;
  if (!loaded.records.length || key(loaded.records[0]) < oldest) return null;
  const older = loaded.records.filter(record => key(record) < oldest);
  return { records: [...newest.records, ...older], next_before: older.length ? loaded.next_before : oldest };
}

/** The server gives up on a page after five seconds. A request that is still open long after that has lost its
 *  connection, and without a limit it would look like loading forever. */
export const PAGE_DEADLINE = 30000;
export async function withDeadline<T>(signal: AbortSignal, request: (signal: AbortSignal) => Promise<T>, limit = PAGE_DEADLINE): Promise<T> {
  const page = new AbortController(), stop = () => page.abort();
  let late = false;
  if (signal.aborted) stop();
  signal.addEventListener("abort", stop);
  const timer = setTimeout(() => { late = true; stop(); }, limit);
  try {
    return await request(page.signal);
  } catch (error) {
    if (late) throw new Error(`The server did not answer within ${Math.round(limit / 1000)} seconds. Check the connection and try again.`);
    throw error;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", stop);
  }
}

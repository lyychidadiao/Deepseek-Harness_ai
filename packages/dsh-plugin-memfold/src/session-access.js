import { extractManifestsFromEvent, mergeManifests } from './core/index.js'

/** Read exactly one raw event, including events shadowed out of the surface. */
export async function readEventAt(session, seq) {
  const events = await session.readEvents(seq, seq + 1)
  return events?.[0]
}

/** Merge every manifest embedded in a checkpoint message currently on the surface. */
export async function loadManifestsFromSurface(session) {
  const manifests = []
  for (const seq of [...session.surface.nodes]) {
    const event = await readEventAt(session, seq)
    if (event) manifests.push(...extractManifestsFromEvent(event))
  }
  return mergeManifests(manifests)
}

/** Read all raw events for a page range. */
export async function readSpanEvents(session, span) {
  return await session.readEvents(span.start, span.end + 1)
}

/** Build a seq -> page id map from the merged manifest. */
export function pageIdBySeq(manifest) {
  const map = new Map()
  for (const span of manifest.spans ?? []) {
    for (let seq = span.start; seq <= span.end; seq++) {
      if (!map.has(seq)) map.set(seq, span.id)
    }
  }
  return map
}

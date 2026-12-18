import { STORYFORGE_STORES } from '../db/schema'

export type NovelTableName = keyof typeof STORYFORGE_STORES

/**
 * Frozen Dexie v22 novel-domain table subset (80 tables).
 *
 * Included tables cover the complete long-form & short-form novel authoring workflow:
 * projects/worlds/works, chapters/outlines/detailedOutlines/foreshadows/storyArcs,
 * characters/worldbuilding/codex/cultivation/history/geography, information-boundary
 * & temporal consistency ledgers, retrieval chunks & summaries, DOCX/PDF/MD imports,
 * references, work covers/media blobs, durable agent runs/checkpoints/artifacts,
 * node flows, narrative modules, world releases/revisions, prompt templates/workflows,
 * and AI usage logs.
 */
export const NIMI_NOVEL_ROOT_TABLES = Object.freeze(['projects'] as const)

/** Project-scoped tables directly indexed by `projectId`. */
export const NIMI_NOVEL_DIRECT_PROJECT_TABLES = Object.freeze([
  'worlds',
  'works',
  'workCharacterBindings',
  'ownershipScopeChanges',
  'worldviews',
  'storyCores',
  'powerSystems',
  'characters',
  'characterRelations',
  'outlineNodes',
  'detailedOutlines',
  'chapters',
  'foreshadows',
  'storyArcs',
  'emotionBeatCards',
  'notes',
  'snapshots',
  'geographies',
  'histories',
  'creativeRules',
  'worldNodes',
  'historicalTimelineEvents',
  'historicalKeywords',
  'importantLocations',
  'worldRulesProfiles',
  'worldGroups',
  'worldGroupLinks',
  'cultivationSystems',
  'cultivationProgress',
  'codexCategories',
  'codexEntries',
  'stateCards',
  'itemLedger',
  'storyTimelineEvents',
  'temporalFacts',
  'knowledgeLedger',
  'storylineProgress',
  'storylineCrossings',
  'retrievalChunks',
  'narrativeSummaryNodes',
  'shortNovelProductions',
  'creationReleases',
  'creationReleaseAssets',
  'characterDrivenPlans',
  'inspirationWorkspaces',
  'userStyleProfiles',
  'references',
  'referenceAnalysisRuns',
  'importJobs',
  'importSessions',
  'workCoverDrafts',
  'workCoverAssets',
  'workCoverAdoptions',
  'mediaBlobObjects',
  'agentConversations',
  'agentEvents',
  'agentRuns',
  'agentRunEvents',
  'agentRunCheckpoints',
  'agentRunArtifacts',
  'nodeFlows',
  'nodeRuns',
  'narrativeModules',
  'narrativeNodes',
  'narrativeBeats',
  'narrativeChoices',
  'worldRevisions',
  'worldReleases',
  'worldSourceReceipts',
  'worldNarrativeIndexCaches',
  'worldDerivations',
  'workspaceDocuments',
] as const)

/** Child tables scoped transitively via parent foreign keys (`sessionId` or `referenceId`). */
export const NIMI_NOVEL_TRANSITIVE_CHILD_TABLES = Object.freeze([
  { table: 'importLogs', parentTable: 'importSessions', foreignKey: 'sessionId', parentKey: 'id' },
  { table: 'importFiles', parentTable: 'importSessions', foreignKey: 'sessionId', parentKey: 'id' },
  { table: 'referenceChunkAnalysis', parentTable: 'references', foreignKey: 'referenceId', parentKey: 'id' },
  { table: 'referenceAnalysisSources', parentTable: 'referenceAnalysisRuns', foreignKey: 'analysisRunId', parentKey: 'id' },
] as const)

/** Global (cross-project / account-level) novel authoring tables. */
export const NIMI_NOVEL_GLOBAL_TABLES = Object.freeze([
  'promptTemplates',
  'promptWorkflows',
  'aiUsageLog',
] as const)

/** Complete frozen 80-table novel subset persisted to Nimi Runtime storage + assets. */
export const NIMI_NOVEL_ALL_TABLES: readonly NovelTableName[] = Object.freeze([
  ...NIMI_NOVEL_ROOT_TABLES,
  ...NIMI_NOVEL_DIRECT_PROJECT_TABLES,
  ...NIMI_NOVEL_TRANSITIVE_CHILD_TABLES.map(entry => entry.table),
  ...NIMI_NOVEL_GLOBAL_TABLES,
] as const)

export const NIMI_NOVEL_TABLE_SET: ReadonlySet<string> = new Set<string>(NIMI_NOVEL_ALL_TABLES)

/**
 * Frozen list of 61 excluded non-novel product & ephemeral receipt tables.
 * These tables remain defined in Dexie v22 schema for compatibility with upstream
 * `ensure-schema.ts`, but are NEVER serialized or persisted to Nimi Runtime storage.
 */
export const NIMI_EXCLUDED_NON_NOVEL_TABLES: readonly NovelTableName[] = Object.freeze([
  // Screenplay (4)
  'screenplayScenes',
  'screenplayBeats',
  'screenplaySceneCards',
  'screenplayReviewIssues',
  // Comic (7)
  'comicPages',
  'comicPanels',
  'comicVisualSubjects',
  'comicMediaAssets',
  'comicScriptBeats',
  'comicPagePlans',
  'comicReviewIssues',
  // Motion Drama (12)
  'motionDramaProductions',
  'motionDramaSeriesBibles',
  'motionDramaEpisodes',
  'motionDramaScriptScenes',
  'motionDramaAssetSubjects',
  'motionDramaAssetVersions',
  'motionDramaAssetBindings',
  'motionDramaShots',
  'motionDramaShotReferences',
  'motionDramaPromptOverrides',
  'motionDramaPromptPacks',
  'motionDramaReviewIssues',
  // Adaptation (5)
  'adaptationProjects',
  'adaptationSourceUnits',
  'adaptationSourceFacts',
  'adaptationCausalEdges',
  'adaptationDecisions',
  // Interactive / Product Runtime / TTRPG / AVG / AI Town / Character Chat (21)
  'productProductions',
  'productProductionBriefs',
  'productProductionCommands',
  'productBuilds',
  'productBuildArtifacts',
  'productQualityGateReceipts',
  'productReleases',
  'productMediaAssets',
  'productMediaBlobs',
  'productRuntimeSessions',
  'productRuntimeEvents',
  'productRuntimeCheckpoints',
  'ttrpgRulePacks',
  'ttrpgSessionParticipants',
  'ttrpgNarrativeMemories',
  'ttrpgRuntimeAssetRequests',
  'ttrpgAuthoringDrafts',
  'avgDraftMedia',
  'avgAuthoringDrafts',
  'aiTownAuthoringDrafts',
  'chatAuthoringDrafts',
  // Plugin / Extension Subsystem (5)
  'extensionPackages',
  'extensionProfiles',
  'extensionRecords',
  'extensionContracts',
  'extensionOperations',
  // Local ephemeral operation receipts / stream buffers (7)
  'workspaceDeletionReceipts',
  'worldWorkSelectionReceipts',
  'extensionScopeActionReceipts',
  'codexRunOperationReceipts',
  'usageClearReceipts',
  'workNoteOperationReceipts',
  'workCoverResponseBuffers',
] as const)

/**
 * Verifies at runtime/test-time that the frozen novel subset (80) and excluded set (61)
 * form an exact disjoint partition of every Dexie v22 store in `STORYFORGE_STORES` (141).
 */
export function assertFrozenNovelTablePartition(): void {
  const allSchemaTables = Object.keys(STORYFORGE_STORES).sort()
  const novelSet = new Set<string>(NIMI_NOVEL_ALL_TABLES)
  const excludedSet = new Set<string>(NIMI_EXCLUDED_NON_NOVEL_TABLES)

  if (novelSet.size !== NIMI_NOVEL_ALL_TABLES.length) {
    throw new Error('[nimi-storage] Duplicate entry detected in NIMI_NOVEL_ALL_TABLES')
  }
  if (excludedSet.size !== NIMI_EXCLUDED_NON_NOVEL_TABLES.length) {
    throw new Error('[nimi-storage] Duplicate entry detected in NIMI_EXCLUDED_NON_NOVEL_TABLES')
  }

  for (const name of novelSet) {
    if (excludedSet.has(name)) {
      throw new Error(`[nimi-storage] Table "${name}" appears in both novel and excluded sets`)
    }
  }

  const combined = [...novelSet, ...excludedSet].sort()
  if (
    combined.length !== allSchemaTables.length
    || combined.some((name, index) => name !== allSchemaTables[index])
  ) {
    const missing = allSchemaTables.filter(name => !novelSet.has(name) && !excludedSet.has(name))
    const extra = combined.filter(name => !Object.prototype.hasOwnProperty.call(STORYFORGE_STORES, name))
    throw new Error(
      `[nimi-storage] Frozen table partition mismatch (missing: [${missing.join(', ')}], extra: [${extra.join(', ')}])`,
    )
  }
}

assertFrozenNovelTablePartition()

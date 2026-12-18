import type { WorkCoverDraftV1, WorkCoverAssetV1, WorkCoverAdoptionV1, WorkCoverResponseBufferV1 } from '../work-cover/types'
import { IS_SHOWCASE, SHOWCASE_DATABASE } from '../showcase/policy'
import { IS_ADVENTURE_WEB_PLAYER, adventureWebPlayerIdentity, adventureWebPlayerStorageName } from '../adventure/web-player-policy'
import { IS_NIMI_BUILD } from '../nimi/mode'
import type { ExtensionPackage, ExtensionProfile, ExtensionRecord, ExtensionContract, ExtensionOperation } from '../extensions/types'
import type { TtrpgAuthoringDraftV1 } from "../ttrpg/authoring-contract";
import type { TtrpgNarrativeMemoryV1 } from '../ttrpg/narrative-memory'
import type { ChatAuthoringDraftV1 } from '../character-interaction/authoring-contract'
import type { AvgAuthoringDraftV1, AvgDraftMediaV1 } from '../avg/authoring-contract'
import Dexie, { type Table } from 'dexie'
import type { WorldNarrativeIndexCacheV1 } from '../types/narrative-index-cache'
import type {
  AdaptationProject,
  AdaptationCausalEdgeV1,
  AdaptationDecisionV1,
  AdaptationSourceFactV1,
  AdaptationSourceUnit,
  AgentConversation,
  AgentEvent,
  AgentRunArtifactRecordV1,
  AgentRunCheckpointRecord,
  AgentRunEventRecord,
  AgentRunRecord,
  Chapter,
  Character,
  CharacterDrivenPlan,
  CharacterRelation,
  CodexCategory,
  CodexEntry,
  ComicMediaAsset,
  ComicPage,
  ComicPagePlanV1,
  ComicPanel,
  ComicReviewIssueV1,
  ComicScriptBeatV1,
  ComicVisualSubject,
  CreationReleaseAssetV1,
  CreationReleaseV1,
  CreativeRules,
  CultivationProgress,
  CultivationSystem,
  DetailedOutline,
  EmotionBeatCard,
  Foreshadow,
  Geography,
  HistoricalKeyword,
  HistoricalTimelineEvent,
  History,
  ImportantLocation,
  ImportFileBlob,
  ImportJob,
  ImportLog,
  ImportSession,
  InspirationWorkspace,
  ItemLedgerEntry,
  MediaBlobObjectRecordV1,
  MotionDramaAssetBindingV1,
  MotionDramaAssetSubjectV1,
  MotionDramaAssetVersionV1,
  MotionDramaEpisodeV1,
  MotionDramaProductionV1,
  MotionDramaPromptOverrideV1,
  MotionDramaPromptPackV1,
  MotionDramaReviewIssueV1,
  MotionDramaScriptSceneV1,
  MotionDramaSeriesBibleRecordV1,
  MotionDramaShotReferenceV1,
  MotionDramaShotV1,
  NarrativeBeat,
  NarrativeChoice,
  NarrativeModule,
  NarrativeNode,
  NodeFlow,
  NodeRunRecord,
  Note,
  OutlineNode,
  OwnershipScopeChangeRecord,
  PowerSystem,
  ProductBuildArtifactRecordV1,
  ProductBuildRecordV1,
  ProductMediaAsset,
  ProductMediaBlob,
  ProductProductionBriefRecordV1,
  ProductProductionCommandRecordV1,
  ProductProductionRecordV1,
  ProductQualityGateReceiptRecordV1,
  ProductRelease,
  ProductRuntimeCheckpoint,
  ProductRuntimeEvent,
  ProductRuntimeSession,
  Project,
  PromptTemplate,
  PromptWorkflow,
  Reference,
  ReferenceAnalysisRun,
  ReferenceAnalysisSource,
  ReferenceChunkAnalysis,
  ScreenplayScene,
  ScreenplayBeatV1,
  ScreenplayReviewIssueV1,
  ScreenplaySceneCardV1,
  Snapshot,
  ShortNovelProductionV1,
  StateCard,
  StoryArc,
  StoryCore,
  StorylineCrossing,
  StorylineProgress,
  StoryTimelineEvent,
  TtrpgRulePackRecordV1,
  TtrpgRuntimeAssetRequestRecordV1,
  TtrpgSessionParticipantRecordV2,
  UserStyleProfile,
  Work,
  WorkCharacterBinding,
  WorkspaceDocumentBindingV1,
  World,
  WorldDerivationV1,
  WorldGroup,
  WorldGroupLink,
  WorldNode,
  WorldRelease,
  WorldSourceReceiptV1,
  WorldRevision,
  WorldRulesProfile,
  Worldview,
} from '../types'
import type { AIUsageClearReceiptV1, AIUsageEntry } from '../ai/usage-log'
import type { KnowledgeLedgerEntry } from '../types/knowledge-ledger'
import type { NarrativeSummaryNode } from '../types/narrative-summary'
import type { RetrievalChunk } from '../types/retrieval-chunk'
import type { TemporalFact } from '../types/temporal-fact'

export const STORYFORGE_DATABASE_NAME = 'storyforge-core'
export const STORYFORGE_GUEST_DATABASE_NAME = 'storyforge-guest'
export const STORYFORGE_SCHEMA_VERSION = 22

/** The hard-cutover baseline released before independent creation releases. */
export const STORYFORGE_STORES_V1 = {
  projects: '++id, &workspaceUid, workspacePurpose, name, createdAt, updatedAt',
  worlds: '++id, projectId, identityKind, code, [projectId+identityKind], [projectId+updatedAt]',
  works: '++id, projectId, worldId, code, &[projectId+code], [projectId+worldId], [worldId+updatedAt], status, activeNarrativeModuleId',
  workCharacterBindings: '++id, projectId, workId, characterId, &[workId+characterId], [projectId+workId]',
  ownershipScopeChanges: '++id, projectId, worldId, workId, tableName, recordId, createdAt',
  worldviews: '++id, projectId',
  storyCores: '++id, projectId',
  powerSystems: '++id, projectId',
  characters: '++id, projectId, name, roleWeight, moralAxis, orderAxis, statusEvidenceChapterId',
  outlineNodes: '++id, projectId, parentId, order, type',
  chapters: '++id, projectId, outlineNodeId, order, status',
  foreshadows: '++id, projectId, status, type',
  geographies: '++id, projectId',
  histories: '++id, projectId',
  creativeRules: '++id, projectId',
  characterRelations: '++id, projectId, fromCharacterId, toCharacterId',
  snapshots: '++id, projectId, type, createdAt',
  references: '++id, projectId, type, createdAt',
  promptTemplates: '++id, scope, moduleKey, isActive, updatedAt',
  detailedOutlines: '++id, projectId, outlineNodeId',
  importJobs: '++id, projectId, type, status, createdAt',
  importSessions: '++id, projectId, status, updatedAt, fileHash, targetWorldGroupId',
  importLogs: '++id, sessionId, chunkIndex, createdAt',
  importFiles: 'sessionId, fileHash, createdAt',
  promptWorkflows: '++id, scope, isDefault, updatedAt',
  referenceChunkAnalysis: '++id, referenceId, analysisRunId, [analysisRunId+chunkIndex], chunkIndex',
  referenceAnalysisRuns: '++id, projectId, referenceId, [referenceId+version], status, updatedAt',
  referenceAnalysisSources: 'analysisRunId, fileHash, createdAt',
  stateCards: '++id, projectId, category, entityName, lastChapterId',
  emotionBeatCards: '++id, projectId, chapterId',
  storyArcs: '++id, projectId, type, sourceStoryCoreId, producerRunId',
  notes: '++id, projectId, chapterId, pinned',
  worldNodes: '++id, projectId, parentId, sortOrder',
  historicalTimelineEvents: '++id, projectId, era, year',
  historicalKeywords: '++id, projectId, category, era',
  importantLocations: '++id, projectId, parentId, sortOrder',
  worldRulesProfiles: '++id, projectId, worldGroupId',
  worldGroups: '++id, projectId, type, order',
  worldGroupLinks: '++id, projectId, fromGroupId, toGroupId',
  itemLedger: '++id, projectId, itemName, chapterId',
  storyTimelineEvents: '++id, projectId, chapterId, order',
  codexCategories: '++id, projectId, domain, parentId, builtInKey, order',
  codexEntries: '++id, projectId, categoryId, worldGroupId, order, producerRunId',
  cultivationSystems: '++id, projectId, worldGroupId, name',
  cultivationProgress: '++id, projectId, worldGroupId, characterId, cultivationSystemId, sourceChapterId, status',
  characterDrivenPlans: '++id, projectId, status, parentPlanId, updatedAt',
  inspirationWorkspaces: '++id, projectId, updatedAt',
  userStyleProfiles: '++id, projectId',
  aiUsageLog: '++id, projectId, timestamp, category, model',
  temporalFacts: '++id, projectId, worldGroupId, characterId, locationId, codexEntryId, predicate, status, sourceChapterId',
  knowledgeLedger: '++id, projectId, worldGroupId, characterId, knowledgeKey, factId, sourceChapterId, status',
  storylineProgress: '++id, &arcId, projectId, status, lastActiveChapterId',
  storylineCrossings: '++id, projectId, arcIdA, arcIdB, chapterId',
  retrievalChunks: '++id, projectId, worldGroupId, sourceChapterId',
  narrativeSummaryNodes: '++id, projectId, worldGroupId, level, sourceChapterId, sourceOutlineNodeId, status',
  agentConversations: '++id, projectId, worldGroupId, status, updatedAt',
  agentEvents: '++id, projectId, conversationId, durableRunId, [conversationId+sequence], kind, createdAt',
  agentRuns: '++id, projectId, workId, productRuntimeSessionId, productBuildId, worldGroupId, conversationId, parentRunId, &[parentRunId+parentRelation], status, updatedAt',
  agentRunEvents: '++id, projectId, worldGroupId, runId, &[runId+sequence], type, createdAt',
  agentRunCheckpoints: '++id, projectId, worldGroupId, runId, &[runId+throughSequence], createdAt',
  agentRunArtifacts: '++id, projectId, &[projectId+artifactKind+contentHash], contentHash, retentionState, createdAt',
  nodeFlows: '++id, projectId, worldGroupId, updatedAt',
  nodeRuns: '++id, projectId, flowId, status, updatedAt',
  narrativeModules: '++id, projectId, worldId, workId, kind, status, updatedAt',
  narrativeNodes: '++id, projectId, moduleId, sourceOutlineNodeId, order',
  narrativeBeats: '++id, projectId, moduleId, nodeKey, &[moduleId+beatKey], [moduleId+nodeKey], speakerCharacterId, order',
  narrativeChoices: '++id, projectId, moduleId, sourceNodeKey, &[moduleId+choiceKey], [moduleId+sourceNodeKey], targetNodeKey, order',
  worldRevisions: '++id, projectId, worldId, parentRevisionId, revision, contentHash, updatedAt',
  worldReleases: '++id, releaseUid, projectId, worldId, revisionId, version, contentHash, createdAt',
  worldDerivations: '++id, projectId, worldId, sourceWorkspaceUid, sourceWorkCode, sourceContentHash, targetRevisionId, targetReleaseId, createdAt',
  workspaceDocuments: '++id, projectId, workspaceUid, documentId, &[projectId+documentId], relativePath, &[projectId+relativePath], tableName, recordId, &[projectId+tableName+recordId], worldCode, workCode, lastSyncRunId, updatedAt',
  adaptationProjects: '++id, projectId, worldId, &workId, sourceWorkId, sourceOutlineRootId, sourceStartChapterId, sourceEndChapterId, medium, status, updatedAt',
  adaptationSourceUnits: '++id, projectId, workId, adaptationProjectId, &[adaptationProjectId+manifestVersion+sourceUnitKey], [adaptationProjectId+manifestVersion], sourceOutlineNodeId, sourceChapterId, order',
  screenplayScenes: '++id, projectId, workId, adaptationProjectId, &[adaptationProjectId+stableKey], &[adaptationProjectId+episodeNumber+sceneNumber], [adaptationProjectId+episodeNumber], order, status, updatedAt',
  comicPages: '++id, projectId, workId, adaptationProjectId, &[adaptationProjectId+stableKey], &[adaptationProjectId+order], chapterNumber, status, updatedAt',
  comicPanels: '++id, projectId, workId, pageId, &[workId+stableKey], &[pageId+order], status, updatedAt',
  comicVisualSubjects: '++id, projectId, workId, adaptationProjectId, &[workId+stableKey], kind, characterId, locationRefKey, status, updatedAt',
  comicMediaAssets: '++id, projectId, workId, adaptationProjectId, &[workId+stableKey], role, origin, panelId, subjectKey, blobObjectId, disposition, requestHash, &[workId+requestHash+candidateIndex], updatedAt',
  mediaBlobObjects: '++id, projectId, worldId, workId, &[workId+contentHash], mimeType, disposition, storageState, leaseExpiresAt, byteSize, updatedAt',
  productProductions: '++id, projectId, worldId, workId, productType, &[workId+productionKey], [workId+productType], status, currentProductReleaseId, updatedAt',
  productProductionBriefs: '++id, projectId, worldId, workId, productionId, &[productionId+revision], &[productionId+briefHash], [productionId+status], sourceWorldReleaseId, sourcePlanHash, confirmedBriefHash, createdAt',
  productProductionCommands: '++id, projectId, worldId, workId, productionId, &[productionId+commandId], [productionId+status], type, createdAt',
  productBuilds: '++id, projectId, worldId, workId, productionId, &[productionId+buildNumber], [productionId+status], sourceProductReleaseId, packageHash, previewHash, releasedProductReleaseId, updatedAt',
  productBuildArtifacts: '++id, projectId, worldId, workId, buildId, &[buildId+artifactKey+version], [buildId+status], [buildId+requirementKey], producerRunId, blobObjectId, contentHash, createdAt',
  productQualityGateReceipts: '++id, projectId, worldId, workId, buildId, &[buildId+gateId+receiptHash], [buildId+gateId], [buildId+status], gateId, status, createdAt',
  productReleases: '++id, projectId, worldId, workId, productType, productionKey, worldReleaseId, &[workId+productionKey+version], [workId+productType], contentHash, createdAt',
  productMediaAssets: '++id, projectId, worldId, workId, ownerKind, productType, productReleaseId, productRuntimeSessionId, &[productReleaseId+assetKey+version], &[productRuntimeSessionId+assetKey+version], [workId+productType], contentHash, updatedAt',
  productMediaBlobs: '++id, projectId, worldId, workId, &mediaAssetId, blobObjectId',
  ttrpgRulePacks: '++id, projectId, worldId, workId, &[workId+ruleSystemId+ruleSystemVersion], [workId+status], contentHash, updatedAt',
  productRuntimeSessions: '++id, projectId, worldGroupId, worldId, workId, productReleaseId, productBuildId, runtimeSourceHash, kind, status, parentSessionId, updatedAt',
  productRuntimeEvents: '++id, projectId, worldGroupId, sessionId, &[sessionId+sequence], &[sessionId+commandId], type, createdAt',
  productRuntimeCheckpoints: '++id, projectId, worldGroupId, sessionId, [sessionId+throughSequence], createdAt',
  ttrpgSessionParticipants: '++id, projectId, worldGroupId, worldId, workId, sessionId, &[sessionId+seatKey], &[sessionId+viewerKey], [sessionId+actorKey], role, controller, assignmentState, updatedAt',
  ttrpgRuntimeAssetRequests: '++id, projectId, worldGroupId, worldId, workId, sessionId, &[sessionId+requestKey], [sessionId+slotKey], [sessionId+status], priority, mediaAssetId, processorLeaseExpiresAt, updatedAt',
} as const satisfies Record<string, string>

/** The released short-novel schema, retained as the exact v2 migration step. */
export const STORYFORGE_STORES_V2 = {
  ...STORYFORGE_STORES_V1,
  shortNovelProductions: '++id, projectId, worldId, &workId, phase, currentReleaseId, updatedAt',
  creationReleases: '++id, projectId, worldId, workId, productKind, &[workId+productKind+version], contentHash, parentReleaseId, createdAt',
} as const satisfies Record<string, string>

/** The released medium-neutral adaptation analysis schema, retained as the exact v3 migration step. */
export const STORYFORGE_STORES_V3 = {
  ...STORYFORGE_STORES_V2,
  adaptationSourceFacts: '++id, projectId, workId, adaptationProjectId, &[adaptationProjectId+manifestVersion+stableKey], [adaptationProjectId+manifestVersion], kind, authorStatus, updatedAt',
  adaptationCausalEdges: '++id, projectId, workId, adaptationProjectId, &[adaptationProjectId+manifestVersion+stableKey], [adaptationProjectId+manifestVersion], relation, authorStatus, updatedAt',
  adaptationDecisions: '++id, projectId, workId, adaptationProjectId, &[adaptationProjectId+manifestVersion+stableKey], [adaptationProjectId+manifestVersion], action, authorStatus, updatedAt',
} as const satisfies Record<string, string>

/** The released screenplay schema, retained as the exact v4 migration step. */
export const STORYFORGE_STORES_V4 = {
  ...STORYFORGE_STORES_V3,
  screenplayBeats: '++id, projectId, workId, adaptationProjectId, &[adaptationProjectId+manifestVersion+stableKey], [adaptationProjectId+manifestVersion], [adaptationProjectId+episodeNumber], sectionKey, order, updatedAt',
  screenplaySceneCards: '++id, projectId, workId, adaptationProjectId, &[adaptationProjectId+manifestVersion+stableKey], &[adaptationProjectId+episodeNumber+sceneNumber], [adaptationProjectId+manifestVersion], beatKey, order, updatedAt',
  screenplayReviewIssues: '++id, projectId, workId, adaptationProjectId, &[adaptationProjectId+manifestVersion+stableKey], [adaptationProjectId+manifestVersion], sceneKey, category, severity, status, updatedAt',
} as const satisfies Record<string, string>

/** The released v5 schema retained as the exact migration step. */
export const STORYFORGE_STORES_V5 = {
  ...STORYFORGE_STORES_V4,
  comicScriptBeats: '++id, projectId, workId, adaptationProjectId, &[adaptationProjectId+manifestVersion+stableKey], [adaptationProjectId+manifestVersion], chapterNumber, sectionKey, order, updatedAt',
  comicPagePlans: '++id, projectId, workId, adaptationProjectId, &[adaptationProjectId+manifestVersion+stableKey], &[adaptationProjectId+manifestVersion+pageNumber], [adaptationProjectId+manifestVersion], chapterNumber, order, updatedAt',
  comicReviewIssues: '++id, projectId, workId, adaptationProjectId, &[adaptationProjectId+manifestVersion+stableKey], [adaptationProjectId+manifestVersion], pageKey, panelKey, category, severity, status, updatedAt',
  creationReleaseAssets: '++id, projectId, worldId, workId, releaseId, &[releaseId+assetKey], blobObjectId, contentHash, createdAt',
} as const satisfies Record<string, string>

/** The only writable current schema. V6 adds the independent motion-drama preproduction stores. */
export const STORYFORGE_STORES_V6 = {
  ...STORYFORGE_STORES_V5,
  motionDramaProductions: '++id, projectId, worldId, &workId, adaptationProjectId, phase, currentEpisodeNumber, currentReleaseId, updatedAt',
  motionDramaSeriesBibles: '++id, projectId, workId, adaptationProjectId, &[adaptationProjectId+version], sourceManifestVersion, contentHash, createdAt',
  motionDramaEpisodes: '++id, projectId, workId, adaptationProjectId, &[adaptationProjectId+episodeNumber], &[adaptationProjectId+stableKey], manifestVersion, authorStatus, updatedAt',
  motionDramaScriptScenes: '++id, projectId, workId, adaptationProjectId, &[adaptationProjectId+stableKey], &[adaptationProjectId+episodeNumber+sceneNumber], manifestVersion, episodeNumber, order, updatedAt',
  motionDramaAssetSubjects: '++id, projectId, workId, adaptationProjectId, &[adaptationProjectId+stableKey], manifestVersion, kind, authorStatus, updatedAt',
  motionDramaAssetVersions: '++id, projectId, worldId, workId, adaptationProjectId, &[adaptationProjectId+stableKey], &[adaptationProjectId+subjectKey+version], subjectKey, blobObjectId, contentHash, updatedAt',
  motionDramaAssetBindings: '++id, projectId, workId, adaptationProjectId, episodeNumber, shotKey, subjectKey, assetVersionKey, updatedAt',
  motionDramaShots: '++id, projectId, workId, adaptationProjectId, &[adaptationProjectId+stableKey], &[adaptationProjectId+episodeNumber+order], manifestVersion, sceneKey, episodeNumber, order, updatedAt',
  motionDramaShotReferences: '++id, projectId, worldId, workId, adaptationProjectId, &[adaptationProjectId+stableKey], shotKey, role, subjectKey, assetVersionId, blobObjectId, selected, updatedAt',
  motionDramaPromptOverrides: '++id, projectId, workId, stage, scope, episodeNumber, &[workId+stage+scope+episodeNumber], updatedAt',
  motionDramaPromptPacks: '++id, projectId, workId, adaptationProjectId, episodeNumber, provider, &[adaptationProjectId+episodeNumber+provider+version], maturity, contentHash, createdAt',
  motionDramaReviewIssues: '++id, projectId, workId, adaptationProjectId, &[adaptationProjectId+manifestVersion+stableKey], manifestVersion, episodeNumber, sceneKey, shotKey, category, severity, status, updatedAt',
} as const satisfies Record<string, string>

export const STORYFORGE_STORES_V7 = {
  ...STORYFORGE_STORES_V6,
  avgDraftMedia: '++id, projectId, worldId, workId, blobObjectId',
  avgAuthoringDrafts: '++id, projectId, worldId, &workId, worldReleaseId, productionId, updatedAt',
} as const satisfies Record<string, string>

export const STORYFORGE_STORES_V8 = {
  ...STORYFORGE_STORES_V7,
  // A new revision may restore earlier content. Identity is production + revision;
  // the content hash remains indexed and immutable, but is not a revision ID.
  productProductionBriefs: STORYFORGE_STORES_V7.productProductionBriefs.replace('&[productionId+briefHash]', '[productionId+briefHash]'),
  ttrpgAuthoringDrafts: '++id, projectId, worldId, &workId, worldReleaseId, productionId, savedRulePackId, updatedAt',
} as const satisfies Record<string, string>

export const STORYFORGE_STORES_V9 = {
  ...STORYFORGE_STORES_V8,
  aiTownAuthoringDrafts: '++id, projectId, worldId, &workId, worldReleaseId, productionId, updatedAt',
} as const satisfies Record<string, string>

export const STORYFORGE_STORES_V10 = {
  ...STORYFORGE_STORES_V9,
  chatAuthoringDrafts: '++id, projectId, worldId, &workId, worldReleaseId, productionId, updatedAt',
} as const satisfies Record<string, string>

export const STORYFORGE_STORES_V11 = {
  ...STORYFORGE_STORES_V10,
  extensionPackages: '++id, &[pluginId+version], digest, installedAt',
  extensionProfiles: '++id, projectId, worldId, workId, pluginId, &[projectId+ownerKey+pluginId], updatedAt',
  extensionRecords: '++id, projectId, worldId, workId, profileId, &[profileId+generation+key], updatedAt',
  extensionContracts: '++id, projectId, worldId, workId, profileId, &[profileId+digest]',
  extensionOperations: '++id, projectId, worldId, workId, profileId, createdAt',
} as const satisfies Record<string, string>

// Both product branches used v12 with different added stores. The union bridge
// preserves rows from either declaration instead of recreating an existing store.
export const STORYFORGE_STORES_V12 = {
  ...STORYFORGE_STORES_V11,
  ttrpgNarrativeMemories: '++id, projectId, worldGroupId, worldId, workId, sessionId, &[sessionId+revisionKey], [sessionId+reliability], [sessionId+stale], sourceSessionId, fromEventSequence, toEventSequence, derivedFromHash, updatedAt',
  worldNarrativeIndexCaches: '++id, projectId, worldId, &releaseId, lastAccessedAt',
} as const satisfies Record<string, string>

export const STORYFORGE_STORES_V13 = {
  ...STORYFORGE_STORES_V12,
} as const satisfies Record<string, string>

export const STORYFORGE_STORES_V14 = {
  ...STORYFORGE_STORES_V13,
  worldSourceReceipts: '++id, projectId, worldId, worldReleaseId, &[worldId+declarationHash], [worldId+packageDigest], [worldId+releaseUid]',
} as const satisfies Record<string, string>

export const STORYFORGE_STORES_V15 = {
  ...STORYFORGE_STORES_V14,
  workCoverDrafts: '++id, projectId, worldId, &workId, draftKey, selectedAssetId, adoptedAssetId, lastRunId, updatedAt',
  workCoverAssets: '++id, projectId, worldId, workId, &[workId+assetKey], blobObjectId, sourceRunId, parentAssetId, createdAt',
  workCoverAdoptions: '++id, projectId, worldId, workId, &[workId+operationKey], draftId, originalAssetId, finalAssetId, sourceRunId, adoptedAt',
  workCoverResponseBuffers: '++id, projectId, worldId, workId, &runId, &dispatchKey, draftId, assetId, state, updatedAt',
} as const satisfies Record<string, string>

export const STORYFORGE_STORES_V16 = {
  ...STORYFORGE_STORES_V15,
  workCoverAssets: STORYFORGE_STORES_V15.workCoverAssets + ', materializationRunId',
  workCoverAdoptions: STORYFORGE_STORES_V15.workCoverAdoptions + ', materializationRunId',
} as const satisfies Record<string, string>

export const STORYFORGE_STORES_V17 = {
  ...STORYFORGE_STORES_V16,
  workspaceDeletionReceipts: '++id, &operationId, expiresAt',
} as const satisfies Record<string, string>

export const STORYFORGE_STORES_V18 = {
  ...STORYFORGE_STORES_V17,
  worldWorkSelectionReceipts: '++id, &operationId, expiresAt',
} as const satisfies Record<string, string>

export const STORYFORGE_STORES_V19 = {
  ...STORYFORGE_STORES_V18,
  extensionScopeActionReceipts: '++id, &operationId, expiresAt',
} as const satisfies Record<string, string>

export const STORYFORGE_STORES_V20 = {
  ...STORYFORGE_STORES_V19,
  codexRunOperationReceipts: '&operationId, expiresAt',
} as const satisfies Record<string, string>

export const STORYFORGE_STORES_V21 = {
  ...STORYFORGE_STORES_V20,
  usageClearReceipts: '&operationId, expiresAt',
} as const satisfies Record<string, string>

export const STORYFORGE_STORES = {
  ...STORYFORGE_STORES_V21,
  workNoteOperationReceipts: '&operationId, expiresAt',
} as const satisfies Record<string, string>

export class StoryForgeDB extends Dexie {
  workspaceDeletionReceipts!: Table<import('../types/project').WorkspaceDeletionReceiptV1, number>
  worldWorkSelectionReceipts!: Table<import('../types/project').NativeWorkSelectionReceiptV1, number>
  extensionScopeActionReceipts!: Table<import('../extensions/types').ExtensionScopeActionReceiptV1, number>
  codexRunOperationReceipts!: Table<import('../types/codex').CodexRunOperationReceiptV1, string>
  usageClearReceipts!: Table<AIUsageClearReceiptV1, string>
  workNoteOperationReceipts!: Table<import('../storyforge-mcp/work-edit-receipts').WorkEditOperationReceiptV1, string>
  workCoverDrafts!: Table<WorkCoverDraftV1, number>
  workCoverAssets!: Table<WorkCoverAssetV1, number>
  workCoverAdoptions!: Table<WorkCoverAdoptionV1, number>
  workCoverResponseBuffers!: Table<WorkCoverResponseBufferV1, number>
  extensionPackages!: Table<ExtensionPackage, number>
  extensionProfiles!: Table<ExtensionProfile, number>
  extensionRecords!: Table<ExtensionRecord, number>
  extensionContracts!: Table<ExtensionContract, number>
  extensionOperations!: Table<ExtensionOperation, number>
  projects!: Table<Project>
  worlds!: Table<World, number>
  works!: Table<Work, number>
  workCharacterBindings!: Table<WorkCharacterBinding, number>
  ownershipScopeChanges!: Table<OwnershipScopeChangeRecord, number>
  worldviews!: Table<Worldview>
  storyCores!: Table<StoryCore>
  powerSystems!: Table<PowerSystem>
  characters!: Table<Character>
  outlineNodes!: Table<OutlineNode>
  chapters!: Table<Chapter>
  foreshadows!: Table<Foreshadow>
  geographies!: Table<Geography>
  histories!: Table<History>
  creativeRules!: Table<CreativeRules>
  characterRelations!: Table<CharacterRelation>
  snapshots!: Table<Snapshot>
  references!: Table<Reference>
  promptTemplates!: Table<PromptTemplate>
  detailedOutlines!: Table<DetailedOutline>
  importJobs!: Table<ImportJob>
  importSessions!: Table<ImportSession>
  importLogs!: Table<ImportLog>
  importFiles!: Table<ImportFileBlob, number>
  promptWorkflows!: Table<PromptWorkflow>
  referenceChunkAnalysis!: Table<ReferenceChunkAnalysis, number>
  referenceAnalysisRuns!: Table<ReferenceAnalysisRun, number>
  referenceAnalysisSources!: Table<ReferenceAnalysisSource, number>
  stateCards!: Table<StateCard, number>
  emotionBeatCards!: Table<EmotionBeatCard, number>
  storyArcs!: Table<StoryArc, number>
  notes!: Table<Note, number>
  worldNodes!: Table<WorldNode, number>
  historicalTimelineEvents!: Table<HistoricalTimelineEvent, number>
  historicalKeywords!: Table<HistoricalKeyword, number>
  importantLocations!: Table<ImportantLocation, number>
  worldRulesProfiles!: Table<WorldRulesProfile, number>
  worldGroups!: Table<WorldGroup, number>
  worldGroupLinks!: Table<WorldGroupLink, number>
  itemLedger!: Table<ItemLedgerEntry, number>
  storyTimelineEvents!: Table<StoryTimelineEvent, number>
  codexCategories!: Table<CodexCategory, number>
  codexEntries!: Table<CodexEntry, number>
  cultivationSystems!: Table<CultivationSystem, number>
  cultivationProgress!: Table<CultivationProgress, number>
  characterDrivenPlans!: Table<CharacterDrivenPlan, number>
  inspirationWorkspaces!: Table<InspirationWorkspace, number>
  userStyleProfiles!: Table<UserStyleProfile, number>
  aiUsageLog!: Table<AIUsageEntry, number>
  temporalFacts!: Table<TemporalFact, number>
  knowledgeLedger!: Table<KnowledgeLedgerEntry, number>
  storylineProgress!: Table<StorylineProgress, number>
  storylineCrossings!: Table<StorylineCrossing, number>
  retrievalChunks!: Table<RetrievalChunk, number>
  narrativeSummaryNodes!: Table<NarrativeSummaryNode, number>
  agentConversations!: Table<AgentConversation, number>
  agentEvents!: Table<AgentEvent, number>
  agentRuns!: Table<AgentRunRecord, number>
  agentRunEvents!: Table<AgentRunEventRecord, number>
  agentRunCheckpoints!: Table<AgentRunCheckpointRecord, number>
  agentRunArtifacts!: Table<AgentRunArtifactRecordV1, number>
  nodeFlows!: Table<NodeFlow, number>
  nodeRuns!: Table<NodeRunRecord, number>
  narrativeModules!: Table<NarrativeModule, number>
  narrativeNodes!: Table<NarrativeNode, number>
  narrativeBeats!: Table<NarrativeBeat, number>
  narrativeChoices!: Table<NarrativeChoice, number>
  worldRevisions!: Table<WorldRevision, number>
  worldReleases!: Table<WorldRelease, number>
  worldSourceReceipts!: Table<WorldSourceReceiptV1, number>
  worldNarrativeIndexCaches!: Table<WorldNarrativeIndexCacheV1, number>
  worldDerivations!: Table<WorldDerivationV1, number>
  workspaceDocuments!: Table<WorkspaceDocumentBindingV1, number>
  adaptationProjects!: Table<AdaptationProject, number>
  adaptationSourceUnits!: Table<AdaptationSourceUnit, number>
  adaptationSourceFacts!: Table<AdaptationSourceFactV1, number>
  adaptationCausalEdges!: Table<AdaptationCausalEdgeV1, number>
  adaptationDecisions!: Table<AdaptationDecisionV1, number>
  screenplayBeats!: Table<ScreenplayBeatV1, number>
  screenplaySceneCards!: Table<ScreenplaySceneCardV1, number>
  screenplayReviewIssues!: Table<ScreenplayReviewIssueV1, number>
  screenplayScenes!: Table<ScreenplayScene, number>
  comicScriptBeats!: Table<ComicScriptBeatV1, number>
  comicPagePlans!: Table<ComicPagePlanV1, number>
  comicReviewIssues!: Table<ComicReviewIssueV1, number>
  comicPages!: Table<ComicPage, number>
  comicPanels!: Table<ComicPanel, number>
  comicVisualSubjects!: Table<ComicVisualSubject, number>
  comicMediaAssets!: Table<ComicMediaAsset, number>
  mediaBlobObjects!: Table<MediaBlobObjectRecordV1, number>
  productProductions!: Table<ProductProductionRecordV1, number>
  productProductionBriefs!: Table<ProductProductionBriefRecordV1, number>
  productProductionCommands!: Table<ProductProductionCommandRecordV1, number>
  productBuilds!: Table<ProductBuildRecordV1, number>
  productBuildArtifacts!: Table<ProductBuildArtifactRecordV1, number>
  productQualityGateReceipts!: Table<ProductQualityGateReceiptRecordV1, number>
  productReleases!: Table<ProductRelease, number>
  productMediaAssets!: Table<ProductMediaAsset, number>
  productMediaBlobs!: Table<ProductMediaBlob, number>
  ttrpgRulePacks!: Table<TtrpgRulePackRecordV1, number>
  productRuntimeSessions!: Table<ProductRuntimeSession, number>
  productRuntimeEvents!: Table<ProductRuntimeEvent, number>
  productRuntimeCheckpoints!: Table<ProductRuntimeCheckpoint, number>
  ttrpgSessionParticipants!: Table<TtrpgSessionParticipantRecordV2, number>
  ttrpgNarrativeMemories!: Table<TtrpgNarrativeMemoryV1, number>
  ttrpgRuntimeAssetRequests!: Table<TtrpgRuntimeAssetRequestRecordV1, number>
  shortNovelProductions!: Table<ShortNovelProductionV1, number>
  creationReleases!: Table<CreationReleaseV1, number>
  creationReleaseAssets!: Table<CreationReleaseAssetV1, number>
  avgDraftMedia!: Table<AvgDraftMediaV1, number>
  aiTownAuthoringDrafts!: Table<import("../ai-town/authoring-contract").AiTownAuthoringDraftV1, number>
  ttrpgAuthoringDrafts!: Table<TtrpgAuthoringDraftV1, number>
  chatAuthoringDrafts!: Table<ChatAuthoringDraftV1, number>
  avgAuthoringDrafts!: Table<AvgAuthoringDraftV1, number>
  motionDramaProductions!: Table<MotionDramaProductionV1, number>
  motionDramaSeriesBibles!: Table<MotionDramaSeriesBibleRecordV1, number>
  motionDramaEpisodes!: Table<MotionDramaEpisodeV1, number>
  motionDramaScriptScenes!: Table<MotionDramaScriptSceneV1, number>
  motionDramaAssetSubjects!: Table<MotionDramaAssetSubjectV1, number>
  motionDramaAssetVersions!: Table<MotionDramaAssetVersionV1, number>
  motionDramaAssetBindings!: Table<MotionDramaAssetBindingV1, number>
  motionDramaShots!: Table<MotionDramaShotV1, number>
  motionDramaShotReferences!: Table<MotionDramaShotReferenceV1, number>
  motionDramaPromptOverrides!: Table<MotionDramaPromptOverrideV1, number>
  motionDramaPromptPacks!: Table<MotionDramaPromptPackV1, number>
  motionDramaReviewIssues!: Table<MotionDramaReviewIssueV1, number>

  constructor(databaseName = STORYFORGE_DATABASE_NAME) {
    super(databaseName)
    this.version(1).stores(STORYFORGE_STORES_V1)
    this.version(2).stores(STORYFORGE_STORES_V2)
    this.version(3).stores(STORYFORGE_STORES_V3)
    this.version(4).stores(STORYFORGE_STORES_V4)
    this.version(5).stores(STORYFORGE_STORES_V5)
    this.version(6).stores(STORYFORGE_STORES_V6)
    this.version(7).stores(STORYFORGE_STORES_V7)
    this.version(8).stores({ ...STORYFORGE_STORES_V8, chatAuthoringDrafts: STORYFORGE_STORES.chatAuthoringDrafts })
    // The chat branch also shipped a v8 schema. Preserve its existing draft store
    // through the v9 bridge; v10 adds it for databases already running town v9.
    this.version(9).stores({ ...STORYFORGE_STORES_V9, chatAuthoringDrafts: STORYFORGE_STORES.chatAuthoringDrafts })
    this.version(10).stores(STORYFORGE_STORES_V10)
    this.version(11).stores(STORYFORGE_STORES_V11)
    this.version(12).stores(STORYFORGE_STORES_V12)
    this.version(13).stores(STORYFORGE_STORES_V13)
    this.version(14).stores(STORYFORGE_STORES_V14)
    this.version(15).stores(STORYFORGE_STORES_V15)
    this.version(16).stores(STORYFORGE_STORES_V16)
    this.version(17).stores(STORYFORGE_STORES_V17)
    this.version(18).stores(STORYFORGE_STORES_V18)
    this.version(19).stores(STORYFORGE_STORES_V19)
    this.version(20).stores(STORYFORGE_STORES_V20)
    this.version(21).stores(STORYFORGE_STORES_V21)
    this.version(STORYFORGE_SCHEMA_VERSION).stores(STORYFORGE_STORES)
  }
}

const initialDatabaseName = IS_ADVENTURE_WEB_PLAYER
  ? adventureWebPlayerStorageName(adventureWebPlayerIdentity())
  : IS_SHOWCASE
    ? SHOWCASE_DATABASE
    : IS_NIMI_BUILD
      ? STORYFORGE_GUEST_DATABASE_NAME
      : STORYFORGE_DATABASE_NAME

export type StoryForgeDbMutationListener = (tableName: string, operation: 'create' | 'update' | 'delete', databaseName: string) => void

let activeDb: StoryForgeDB = new StoryForgeDB(initialDatabaseName)
let mutationSuppressionDepth = 0
const mutationListeners = new Set<StoryForgeDbMutationListener>()
const tableProxyCache = new Map<string, Table>()
const hookedDatabases = new WeakSet<StoryForgeDB>()
let dbProxyRef: StoryForgeDB | null = null

function attachDatabaseHooks(instance: StoryForgeDB): void {
  if (hookedDatabases.has(instance)) return
  hookedDatabases.add(instance)
  const rawCreateTransaction = (instance as unknown as {
    _createTransaction?: (...args: unknown[]) => { db: unknown }
  })._createTransaction
  if (typeof rawCreateTransaction === 'function') {
    ;(instance as unknown as {
      _createTransaction: (...args: unknown[]) => { db: unknown }
    })._createTransaction = function (...args: unknown[]) {
      const tx = rawCreateTransaction.apply(instance, args)
      if (dbProxyRef) {
        tx.db = dbProxyRef
      }
      return tx
    }
  }
  const rawTransaction = (instance as unknown as {
    _transaction?: (...args: unknown[]) => unknown
  })._transaction
  if (typeof rawTransaction === 'function') {
    ;(instance as unknown as {
      _transaction: (...args: unknown[]) => unknown
    })._transaction = function (...args: unknown[]) {
      return rawTransaction.apply(dbProxyRef ?? instance, args)
    }
  }
  for (const tableName of Object.keys(STORYFORGE_STORES)) {
    const table = instance.table(tableName)
    const emit = (operation: 'create' | 'update' | 'delete') => {
      if (mutationSuppressionDepth > 0 || mutationListeners.size === 0) return
      for (const listener of mutationListeners) {
        try {
          listener(tableName, operation, instance.name)
        } catch {
          // Never abort an IndexedDB transaction from an observer callback.
        }
      }
    }
    table.hook('creating', () => { emit('create') })
    table.hook('updating', () => { emit('update') })
    table.hook('deleting', () => { emit('delete') })
  }
}

attachDatabaseHooks(activeDb)

export function subscribeStoryForgeDbMutations(listener: StoryForgeDbMutationListener): () => void {
  mutationListeners.add(listener)
  return () => {
    mutationListeners.delete(listener)
  }
}

export async function withSuppressedStoryForgeDbMutations<T>(fn: () => Promise<T>): Promise<T> {
  mutationSuppressionDepth += 1
  try {
    return await fn()
  } finally {
    mutationSuppressionDepth = Math.max(0, mutationSuppressionDepth - 1)
  }
}

export function getActiveStoryForgeDb(): StoryForgeDB {
  return activeDb
}

export function getActiveStoryForgeDbName(): string {
  return activeDb.name
}

export async function switchStoryForgeDatabase(
  databaseName: string,
  options?: { open?: boolean },
): Promise<StoryForgeDB> {
  if (activeDb.name === databaseName) {
    if (options?.open !== false && !activeDb.isOpen()) {
      await activeDb.open()
    }
    return activeDb
  }
  const previous = activeDb
  previous.close()
  const next = new StoryForgeDB(databaseName)
  attachDatabaseHooks(next)
  activeDb = next
  if (options?.open !== false) {
    await next.open()
  }
  return next
}

export async function deleteStoryForgeDatabase(databaseName: string): Promise<void> {
  if (activeDb.name === databaseName) {
    activeDb.close()
  }
  await Dexie.delete(databaseName)
}

function getLiveTableProxy(tableName: string): Table {
  const cached = tableProxyCache.get(tableName)
  if (cached) return cached
  const proxy = new Proxy({} as Table, {
    get(_target, prop) {
      const realTable = activeDb.table(tableName)
      const value = Reflect.get(realTable, prop, realTable)
      return typeof value === 'function' ? value.bind(realTable) : value
    },
    set(_target, prop, value) {
      const realTable = activeDb.table(tableName)
      return Reflect.set(realTable, prop, value, realTable)
    },
    has(_target, prop) {
      return prop in activeDb.table(tableName)
    },
    ownKeys() {
      return Reflect.ownKeys(activeDb.table(tableName))
    },
    getOwnPropertyDescriptor(_target, prop) {
      return Reflect.getOwnPropertyDescriptor(activeDb.table(tableName), prop)
    },
  })
  tableProxyCache.set(tableName, proxy)
  return proxy
}

function resolveTransactionTableArg(arg: unknown): unknown {
  if (Array.isArray(arg)) {
    return arg.map(resolveTransactionTableArg)
  }
  if (
    arg !== null
    && typeof arg === 'object'
    && typeof (arg as { name?: unknown }).name === 'string'
    && Object.prototype.hasOwnProperty.call(STORYFORGE_STORES, (arg as { name: string }).name)
  ) {
    return activeDb.table((arg as { name: string }).name)
  }
  return arg
}

export const db: StoryForgeDB = new Proxy({} as StoryForgeDB, {
  get(_target, prop) {
    if (prop === 'transaction') {
      return (...args: unknown[]) => {
        const mapped = args.map((arg, index) => {
          if (index === 0 || index === args.length - 1) return arg
          return resolveTransactionTableArg(arg)
        })
        return Reflect.apply(activeDb.transaction, activeDb, mapped)
      }
    }
    if (prop === 'table') {
      return (name: string) =>
        Object.prototype.hasOwnProperty.call(STORYFORGE_STORES, name)
          ? getLiveTableProxy(name)
          : activeDb.table(name)
    }
    if (typeof prop === 'string' && Object.prototype.hasOwnProperty.call(STORYFORGE_STORES, prop)) {
      return getLiveTableProxy(prop)
    }
    const value = Reflect.get(activeDb, prop, activeDb)
    return typeof value === 'function' ? value.bind(activeDb) : value
  },
  set(_target, prop, value) {
    return Reflect.set(activeDb, prop, value, activeDb)
  },
  has(_target, prop) {
    return prop in activeDb
  },
  getPrototypeOf() {
    return StoryForgeDB.prototype
  },
})

dbProxyRef = db

import { z } from 'zod';

export const nodeStyleSchema = z.object({
  fill: z.string().optional(),
  fillGradient: z.string().optional(),
  stroke: z.string().optional(),
  strokeWidth: z.number().optional(),
  dashed: z.boolean().optional(),
  dashPattern: z.enum(['solid', 'dashed', 'dotted']).optional(),
  fontSize: z.number().optional(),
  fontColor: z.string().optional(),
  fontFamily: z.string().optional(),
  fontStyle: z.number().optional(),
  labelBackgroundColor: z.string().optional(),
  labelBorderColor: z.string().optional(),
  spacing: z.number().optional(),
  rounded: z.boolean().optional(),
  arcSize: z.number().optional(),
  shadow: z.boolean().optional(),
  glass: z.boolean().optional(),
  sketch: z.boolean().optional(),
  multiple: z.boolean().optional(),
  opacity: z.number().optional(),
  align: z.string().optional(),
  verticalAlign: z.string().optional(),
  verticalText: z.boolean().optional(),
  rotation: z.number().optional(),
  flipH: z.boolean().optional(),
  flipV: z.boolean().optional(),
});

export const edgeStyleSchema = z.object({
  stroke: z.string().optional(),
  strokeWidth: z.number().optional(),
  dashed: z.boolean().optional(),
  dashPattern: z.enum(['solid', 'dashed', 'dotted']).optional(),
  arrow: z.enum(['classic', 'block', 'open', 'oval', 'diamond', 'none']).optional(),
  startArrow: z.enum(['classic', 'block', 'open', 'oval', 'diamond', 'none']).optional(),
  edgeStyle: z.enum(['orthogonal', 'straight', 'entityRelation', 'elbow']).optional(),
  curved: z.boolean().optional(),
  rounded: z.boolean().optional(),
  shadow: z.boolean().optional(),
  sketch: z.boolean().optional(),
  flowAnimation: z.boolean().optional(),
  fontSize: z.number().optional(),
  fontColor: z.string().optional(),
  fontFamily: z.string().optional(),
  fontStyle: z.number().optional(),
  labelBackgroundColor: z.string().optional(),
  exitX: z.number().optional(),
  exitY: z.number().optional(),
  entryX: z.number().optional(),
  entryY: z.number().optional(),
  exitPerimeter: z.boolean().optional(),
  entryPerimeter: z.boolean().optional(),
  floating: z.boolean().optional(),
  jumpStyle: z.enum(['none', 'arc', 'gap', 'sharp']).optional(),
  jumpSize: z.number().optional(),
  points: z.array(z.tuple([z.number(), z.number()])).optional(),
});

export const freehandPointSchema = z.union([
  z.tuple([z.number(), z.number()]),
  z.tuple([z.number(), z.number(), z.number()]),
]);

export const freehandSchema = z.object({
  points: z.array(freehandPointSchema),
  size: z.number(),
  color: z.string(),
  opacity: z.number(),
  brush: z.enum(['pen', 'brush']),
});

export const tableCellSchema = z.object({
  r: z.number(),
  c: z.number(),
  rowSpan: z.number().optional(),
  colSpan: z.number().optional(),
  text: z.string().optional(),
  fill: z.string().optional(),
});

export const tableSchema = z.object({
  rows: z.number(),
  cols: z.number(),
  cells: z.array(tableCellSchema),
});

export const containerSchema = z.object({
  title: z.string().optional(),
  collapsed: z.boolean().optional(),
  childIds: z.array(z.string()).optional(),
});

export const nodeKindSchema = z.enum(['shape', 'freehand', 'table', 'container', 'text']);

export const diagramLayerSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  visible: z.boolean().default(true),
  locked: z.boolean().default(false),
});

export const diagramNodeSchema = z.object({
  id: z.string().min(1),
  label: z.string().default(''),
  shape: z.string().default('rectangle'),
  x: z.number(),
  y: z.number(),
  w: z.number().positive().default(120),
  h: z.number().positive().default(60),
  style: nodeStyleSchema.optional(),
  kind: nodeKindSchema.optional().default('shape'),
  locked: z.boolean().optional(),
  hidden: z.boolean().optional(),
  groupId: z.string().optional(),
  layerId: z.string().optional(),
  tooltip: z.string().optional(),
  link: z.string().optional(),
  data: z.record(z.string(), z.string()).optional(),
  tags: z.array(z.string()).optional(),
  freehand: freehandSchema.optional(),
  table: tableSchema.optional(),
  container: containerSchema.optional(),
});

export const diagramEdgeSchema = z.object({
  id: z.string().min(1),
  source: z.string().default(''),
  target: z.string().default(''),
  sourcePoint: z.tuple([z.number(), z.number()]).optional(),
  targetPoint: z.tuple([z.number(), z.number()]).optional(),
  label: z.string().optional().default(''),
  style: edgeStyleSchema.optional(),
  tooltip: z.string().optional(),
  link: z.string().optional(),
  data: z.record(z.string(), z.string()).optional(),
  tags: z.array(z.string()).optional(),
});

export const diagramPageSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  nodes: z.array(diagramNodeSchema).default([]),
  edges: z.array(diagramEdgeSchema).default([]),
  layers: z.array(diagramLayerSchema).optional(),
  activeLayerId: z.string().optional(),
  data: z.record(z.string(), z.string()).optional(),
  tags: z.array(z.string()).optional(),
  pageScale: z.number().optional(),
});

export const paperEnum = z.enum([
  'a0',
  'a1',
  'a2',
  'a3',
  'a4-portrait',
  'a4-landscape',
  'a5',
  'a6',
  'a7',
  'b4',
  'b5',
  'letter',
  'legal',
  'tabloid',
  'executive',
  'widescreen-16-9',
  'widescreen-16-10',
  'standard-4-3',
  'custom',
]);

export const themeEnum = z.enum([
  'automatic',
  'classic',
  'simple',
  'fusion',
  'minimal',
  'sketch',
  'atlas',
  'calm',
  'default',
  'tonal',
  'warm',
  'outline',
  'contrast',
  'night',
  'bold',
  'mono',
]);

export const diagramDocumentSchema = z.object({
  version: z.union([z.literal(1), z.literal(2)]).default(2),
  pages: z.array(diagramPageSchema).min(1),
  settings: z
    .object({
      grid: z.boolean().optional(),
      gridSize: z.number().optional(),
      gridColor: z.string().optional(),
      pageView: z.boolean().optional(),
      background: z.string().optional(),
      backgroundImage: z.string().optional(),
      connectionArrows: z.boolean().optional(),
      connectionPoints: z.boolean().optional(),
      snapToPoint: z.boolean().optional(),
      guides: z.boolean().optional(),
      paper: paperEnum.optional(),
      orientation: z.enum(['portrait', 'landscape']).optional(),
      pageWidth: z.number().optional(),
      pageHeight: z.number().optional(),
      pageScale: z.number().optional(),
      theme: themeEnum.optional(),
      uiMode: z.enum(['fusion', 'classic']).optional(),
      appearance: z.enum(['automatic', 'light', 'dark']).optional(),
      ruler: z.boolean().optional(),
      units: z.enum(['pt', 'in', 'mm', 'cm', 'm']).optional(),
      sketch: z.boolean().optional(),
      rounded: z.boolean().optional(),
      shadow: z.boolean().optional(),
      automaticDefaultStyle: z.boolean().optional(),
      flowAnimations: z.boolean().optional(),
      tooltips: z.boolean().optional(),
      pageTabs: z.boolean().optional(),
      showToolRail: z.boolean().optional(),
      colorPalette: z.string().optional(),
    })
    .optional(),
});

export type DiagramDocument = z.infer<typeof diagramDocumentSchema>;
export type DiagramPage = z.infer<typeof diagramPageSchema>;

const MAX_JSON_CHARS = 2_000_000;

function contentSizeOk(doc: unknown) {
  return JSON.stringify(doc).length <= MAX_JSON_CHARS;
}

const emptyQuery = z.object({}).optional();
const emptyParams = z.object({}).optional();
const emptyBody = z.object({}).optional();

export const createDiagramSchema = z.object({
  body: z
    .object({
      title: z.string().min(1).max(255).optional(),
      folderId: z.string().nullable().optional(),
      content: diagramDocumentSchema.optional(),
    })
    .refine((b) => (b.content ? contentSizeOk(b.content) : true), {
      message: 'Diagram content is too large (max ~2MB)',
    }),
  query: emptyQuery,
  params: emptyParams,
});

export const updateDiagramSchema = z.object({
  params: z.object({ id: z.string().min(1) }),
  query: emptyQuery,
  body: z
    .object({
      title: z.string().min(1).max(255).optional(),
      folderId: z.string().nullable().optional(),
      content: diagramDocumentSchema.optional(),
      thumbnailPngKey: z.string().max(512).nullable().optional(),
      forceVersion: z.boolean().optional(),
    })
    .refine(
      (b) =>
        b.title !== undefined ||
        b.folderId !== undefined ||
        b.content !== undefined ||
        b.thumbnailPngKey !== undefined,
      {
        message: 'Nothing to update',
      }
    )
    .refine((b) => (b.content ? contentSizeOk(b.content) : true), {
      message: 'Diagram content is too large (max ~2MB)',
    }),
});

export const diagramIdSchema = z.object({
  params: z.object({ id: z.string().min(1) }),
  query: emptyQuery,
  body: emptyBody,
});

export const restoreVersionSchema = z.object({
  params: z.object({
    id: z.string().min(1),
    version: z.coerce.number().int().positive(),
  }),
  query: emptyQuery,
  body: emptyBody,
});

export const listDiagramsSchema = z.object({
  query: z.object({
    folderId: z.string().optional(),
  }),
  params: emptyParams,
  body: emptyBody,
});

export const createFolderSchema = z.object({
  body: z.object({
    name: z.string().min(1).max(255),
  }),
  query: emptyQuery,
  params: emptyParams,
});

export const updateFolderSchema = z.object({
  params: z.object({ id: z.string().min(1) }),
  body: z.object({
    name: z.string().min(1).max(255),
  }),
  query: emptyQuery,
});

export const folderIdSchema = z.object({
  params: z.object({ id: z.string().min(1) }),
  query: emptyQuery,
  body: emptyBody,
});

export const createShareSchema = z.object({
  params: z.object({ id: z.string().min(1) }),
  body: z.object({
    role: z.enum(['VIEW', 'EDIT']).default('VIEW'),
    expiresAt: z.string().datetime().nullable().optional(),
  }),
  query: emptyQuery,
});

export const shareIdSchema = z.object({
  params: z.object({ shareId: z.string().min(1) }),
  query: emptyQuery,
  body: emptyBody,
});

export const sharedTokenSchema = z.object({
  params: z.object({ token: z.string().min(1) }),
  query: emptyQuery,
  body: emptyBody,
});

export const sharedUpdateSchema = z.object({
  params: z.object({ token: z.string().min(1) }),
  body: z
    .object({
      content: diagramDocumentSchema,
      title: z.string().min(1).max(255).optional(),
      forceVersion: z.boolean().optional(),
    })
    .refine((b) => contentSizeOk(b.content), {
      message: 'Diagram content is too large (max ~2MB)',
    }),
  query: emptyQuery,
});

export const sharedPresenceSchema = z.object({
  params: z.object({ token: z.string().min(1) }),
  body: z.object({
    clientId: z.string().min(8).max(64),
    name: z.string().max(40).optional(),
    x: z.number(),
    y: z.number(),
    selectionIds: z.array(z.string()).max(50).optional(),
  }),
  query: emptyQuery,
});

export const sharedPresenceLeaveSchema = z.object({
  params: z.object({ token: z.string().min(1) }),
  body: z.object({
    clientId: z.string().min(8).max(64),
  }),
  query: emptyQuery,
});

export const getVersionSchema = z.object({
  params: z.object({
    id: z.string().min(1),
    version: z.coerce.number().int().positive(),
  }),
  query: emptyQuery,
  body: emptyBody,
});

export const aiGenerateSchema = z.object({
  body: z.object({
    prompt: z.string().min(3).max(4000),
  }),
  query: emptyQuery,
  params: emptyParams,
});

export const aiEditSchema = z.object({
  params: z.object({ id: z.string().min(1) }),
  body: z.object({
    instruction: z.string().min(2).max(4000),
    page: diagramPageSchema,
  }),
  query: emptyQuery,
});

export const aiFromImageSchema = z.object({
  body: z.object({
    imageBase64: z.string().min(32).max(7_000_000),
    mimeType: z.enum(['image/png', 'image/jpeg', 'image/jpg', 'image/webp']).default('image/png'),
    prompt: z.string().max(1000).optional(),
  }),
  query: emptyQuery,
  params: emptyParams,
});

export const aiAnalyzeSchema = z.object({
  params: z.object({ id: z.string().min(1) }),
  body: z.object({
    page: diagramPageSchema,
  }),
  query: emptyQuery,
});

export const aiExplainSchema = z.object({
  params: z.object({ id: z.string().min(1) }),
  body: z.object({
    page: diagramPageSchema,
  }),
  query: emptyQuery,
});

export const aiExplainSelectionSchema = z.object({
  params: z.object({ id: z.string().min(1) }),
  body: z.object({
    page: diagramPageSchema,
    nodeIds: z.array(z.string().min(1)).min(1).max(50),
  }),
  query: emptyQuery,
});

export const aiDiffSummarySchema = z.object({
  params: z.object({ id: z.string().min(1) }),
  body: z.object({
    fromVersion: z.number().int().positive(),
    toVersion: z.number().int().positive(),
  }),
  query: emptyQuery,
});

export const diagramPatchOpSchema = z.discriminatedUnion('op', [
  z.object({ op: z.literal('addNode'), node: diagramNodeSchema }),
  z.object({
    op: z.literal('updateNode'),
    id: z.string(),
    changes: diagramNodeSchema.partial().omit({ id: true }),
  }),
  z.object({ op: z.literal('removeNode'), id: z.string() }),
  z.object({ op: z.literal('addEdge'), edge: diagramEdgeSchema }),
  z.object({
    op: z.literal('updateEdge'),
    id: z.string(),
    changes: diagramEdgeSchema.partial().omit({ id: true }),
  }),
  z.object({ op: z.literal('removeEdge'), id: z.string() }),
  z.object({ op: z.literal('relabel'), id: z.string(), label: z.string() }),
]);

export type DiagramPatchOp = z.infer<typeof diagramPatchOpSchema>;

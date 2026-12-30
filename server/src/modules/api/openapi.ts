// Документ OpenAPI 3.1. Собирается из описаний операций, поэтому всегда совпадает с тем, что умеет сервер.
import { live, tr } from '@crm/shared/i18n';
import { PROJECT } from '@crm/shared/project';
import { config } from '../../config.ts';
import { listOperations, listScopes, scopesOf, viewOf, type Operation } from '../../core/operations.ts';

const TITLES: Record<number, string> = live({ 400: 'Запрос заполнен неверно', 401: 'Ключа нет, он просрочен или отозван', 403: 'У ключа нет такого разрешения', 404: 'Не найдено или не открыто ключу', 409: 'Уже есть или меняет кто-то ещё', 413: 'Файл слишком большой', 422: 'Выполнить нельзя: в документе или процессе есть замечания, либо Idempotency-Key уже был с другим запросом', 429: 'Слишком много запросов. Подождите столько секунд, сколько в заголовке Retry-After', 500: 'Что-то сломалось на сервере', 502: 'Не ответил чужой сервис: почта, SMS, Телеграм', 503: 'Сейчас занято. Повторите чуть позже' });
const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const json = (schema: unknown, example?: unknown) => ({ 'application/json': { schema, ...(example === undefined ? {} : { example }) } });
const failures = (codes: number[]) =>
  Object.fromEntries(codes.map((c) => [String(c), { description: tr(TITLES[c]), content: json(ref('Error')), ...(c === 429 ? { headers: { 'Retry-After': { description: tr('Через сколько секунд повторить'), schema: { type: 'integer' } } } } : {}) }]));
const limits = () => ({
  'RateLimit-Limit': { description: tr('Сколько запросов в минуту разрешено ключу'), schema: { type: 'integer' } }, 'RateLimit-Remaining': { description: tr('Сколько осталось в этой минуте'), schema: { type: 'integer' } },
});

function operation(op: Operation) {
  const v = viewOf(op);
  const writes = op.kind !== 'read' && !op.own;
  return {
    post: {
      operationId: op.id, summary: v.title, description: v.about, tags: [scopesOf(op)[0] ?? 'common'], 'x-scopes': v.scopes, 'x-kind': op.kind, ...(op.extra ? { 'x-extra': op.extra } : {}),
      ...(writes ? { parameters: [{ $ref: '#/components/parameters/IdempotencyKey' }, { $ref: '#/components/parameters/DryRun' }] } : {}),
      requestBody: { required: true, content: json(v.input, v.example) },
      responses: { 200: { description: tr('Готово'), headers: limits(), content: json(v.output) }, ...failures([400, 401, 403, 404, 409, 413, 422, 429, 500, 502, 503]) },
    },
  };
}

export function openapi(): Record<string, unknown> {
  const file = { type: 'object', required: ['id', 'name', 'mime', 'size'], properties: { id: { type: 'string' }, name: { type: 'string' }, mime: { type: 'string' }, size: { type: 'integer' } } };
  const id = { name: 'id', in: 'path', required: true, description: tr('id файла'), schema: { type: 'string', format: 'uuid' } };
  return {
    openapi: '3.1.1', jsonSchemaDialect: 'https://json-schema.org/draft/2020-12/schema',
    info: {
      title: `${PROJECT} API`, version: '1',
      description: tr('Каждая операция это запрос POST с телом JSON. Ключ передаётся в заголовке Authorization: Bearer. Внутри версии v1 операции и поля не удаляются и не меняют смысл, новые могут добавляться: незнакомые поля в ответе пропускайте.'),
    },
    servers: [{ url: `${config.publicUrl}/api/v1` }],
    security: [{ key: [] }],
    tags: [{ name: 'common', description: tr('Доступно любому ключу') }, ...listScopes().map((s) => ({ name: s.id, description: `${tr(s.name)}. ${tr(s.about)}` }))],
    paths: {
      ...Object.fromEntries(listOperations().map((op) => [`/${op.id}`, operation(op)])),
      '/files': {
        post: {
          operationId: 'files.upload', summary: tr('Загрузить файл формой'), description: tr('Файл до 25 МБ, multipart/form-data. id из ответа ставят в поле типа «Файл».'), tags: ['files'], 'x-scopes': ['files'], 'x-kind': 'write',
          requestBody: { required: true, content: { 'multipart/form-data': { schema: { type: 'object', required: ['file'], properties: { file: { type: 'string', contentMediaType: 'application/octet-stream', description: tr('Файл') } } } } } },
          responses: { 200: { description: tr('Готово'), headers: limits(), content: json(file) }, ...failures([400, 401, 403, 413, 429]) },
        },
      },
      '/files/{id}': {
        get: {
          operationId: 'files.download', summary: tr('Скачать файл'), description: tr('Содержимое файла любого размера.'), tags: ['files'], 'x-scopes': ['files'], 'x-kind': 'read', parameters: [id],
          responses: { 200: { description: tr('Содержимое файла'), headers: limits(), content: { 'application/octet-stream': {} } }, ...failures([401, 403, 404, 429]) },
        },
      },
    },
    components: {
      securitySchemes: { key: { type: 'http', scheme: 'bearer', description: tr('Ключ создаётся в настройках, раздел «API»') } },
      parameters: {
        IdempotencyKey: { name: 'Idempotency-Key', in: 'header', required: false, description: tr('Любая неповторимая строка. Второй запрос с ней за сутки ничего не сделает и вернёт ответ первого'), schema: { type: 'string', minLength: 1, maxLength: 200 } },
        DryRun: { name: 'Dry-Run', in: 'header', required: false, description: tr('true: проверить и вернуть, что получилось бы, ничего не записывая'), schema: { type: 'string', enum: ['true', 'false'] } },
      },
      schemas: {
        Error: {
          type: 'object', required: ['error'],
          properties: {
            error: {
              type: 'object', required: ['code', 'message'],
              properties: {
                code: { type: 'string', description: tr('Постоянный код ошибки') }, message: { type: 'string', description: tr('Что случилось и как исправить') }, fields: { type: 'object', additionalProperties: { type: 'string' }, description: tr('Что не так с каждым полем') },
                options: { type: 'array', items: { type: 'object', required: ['id', 'name'], properties: { id: { type: 'string' }, name: { type: 'string' } } }, description: tr('Подходящие варианты, если название неточное') },
              },
            },
          },
        },
      },
    },
  };
}

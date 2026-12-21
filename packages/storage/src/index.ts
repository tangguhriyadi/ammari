export type { StorageClient } from "./client";
export { S3StorageClient, type S3StorageClientConfig } from "./s3-client";
export { InMemoryStorageClient } from "./memory-client";
export {
  assertValidPrivateKey,
  PrivateObjectExistsError,
  PrivateStorageConfigError,
  type PrivateStorageClient,
} from "./private-client";
export { S3PrivateStorageClient, type S3PrivateStorageClientConfig } from "./private-s3-client";
export { InMemoryPrivateStorageClient } from "./private-memory-client";
export { FsPrivateStorageClient } from "./private-fs-client";
export { createPrivateStorageClientFromEnv, PRIVATE_S3_ENV_VARS, type PrivateStorageEnvOptions } from "./private-env";
export {
  assertVideoSourceKey,
  createVideoSourceStorageFromEnv,
  FsVideoSourceStorage,
  S3VideoSourceStorage,
  VIDEO_SOURCE_SEGMENT,
  VideoSourceNotFoundError,
  type VideoSourceStorage,
  type VideoUploadTarget,
} from "./video-source";

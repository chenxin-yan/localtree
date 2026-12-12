import {
  ConfigSchema,
  ExtensionSchema,
  ProfileSchema,
  ServiceSchema,
} from "@localtree/core/config/schema";

// Infer the public shapes here so declarations do not expose Effect's schema types.
const ConfigShape = ConfigSchema.Type;
const ExtensionShape = ExtensionSchema.Encoded;
const ProfileShape = ProfileSchema.Encoded;
const ServiceShape = ServiceSchema.Type;

export type Config = typeof ConfigShape;
export type Extension = typeof ExtensionShape;
export type Profile = typeof ProfileShape;
export type ServiceDefinition = typeof ServiceShape;

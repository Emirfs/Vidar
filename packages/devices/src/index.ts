/**
 * ESP boards on the internet, reached through public MQTT brokers with end-to-end AES-256-GCM envelopes:
 * device protocol v1, which is field-device's wire protocol (ADR 0017, docs/devices/protocol-v1.md).
 * The service's `DeviceManager` owns the registry and keys; this package only speaks the protocol.
 */
export {
  DISPLAY_COLUMNS,
  DISPLAY_ROWS,
  displayLine,
  isAllowedCommand,
  isReadOnlyCommand,
  nameKey,
} from "./commands.ts";
export {
  type Body,
  EnvelopeError,
  KEY_BYTES,
  MAX_SKEW_S,
  open,
  parseKey,
  peekDevice,
  pythonJson,
  ReplayGuard,
  SeqClock,
  seal,
  topicDown,
  topicUp,
} from "./envelope.ts";
export {
  BROKERS,
  type BrokerStatus,
  DeviceLink,
  type DeviceLinkOptions,
  type DeviceMessage,
  REQUEST_TIMEOUT_MS,
} from "./link.ts";
export { type Broker, MqttClient, type MqttState } from "./mqtt.ts";

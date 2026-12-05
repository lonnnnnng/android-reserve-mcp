export function rnCausalFixture() {
  return ['jsi-call','native-marker','native-echo','fabric-event','fabric-ack','render-commit'].map((stage, index) => ({
    stage, sequence: index + 1, captureId: 'owned-capture', pid: 1234, operationId: 'rn-operation-123',
    ...(stage === 'native-marker' ? { marker: 'RN_NATIVE_MARKER:rn-operation-123' } : {}),
    ...(stage === 'fabric-event' ? { viewId: 91 } : {}),
    ...(stage === 'render-commit' ? { commitSequence: 1 } : {}),
  }));
}

# gen-ui-protocol

Web does not mount a Gen UI host; see the [release boundary](../../../../openspec/specs/aireq-contract-design/spec.md#requirement-发布边界).

A reference identifies an executor-side file without granting access. Path authorization
and normalization remain the executor's responsibility.

The v4 input contract validates `genUiContext` as bounded JSON metadata, not user text.
The protocol does not expose widget state updates, tweaks, or presentation methods.

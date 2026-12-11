---
name: kafka-stream
description: Use when editing server/services/kafka_stream.py: aiokafka consumer, in-memory simulator, buffer caps, batched flush to PostgreSQL.
---

# Kafka Streaming Service (`kafka-stream`)

Guidance for maintaining and testing the async Kafka ingest pipeline in `server/services/kafka_stream.py`.

## Core Architecture

1. **Dual Mode Operation**:
   - **Configured Broker**: when `aiokafka` imports and `KAFKA_BOOTSTRAP_SERVERS` is set, `run_kafka_consumer()` consumes with `aiokafka.AIOKafkaConsumer`. The module has no producer: events reach the buffer through `add_to_batch()` / `process_incoming_event()`.
   - **Simulated Mode**: otherwise `run_kafka_consumer()` hands over to `run_simulated_consumer()`, which runs only when `ENABLE_EVENT_SIMULATOR=true` (`kafka_stream.py:921`) and returns at once without it. It emits only while an SSE listener is attached, and `_simulated_kafka_stats()` mimics partition offsets and lag for the dashboard.

2. **Buffer Safety**:
   - `MAX_BUFFERED_EVENTS`: Hard ceiling (default 10,000) on pending writes. When the buffer is full, oldest events are dropped rather than exhausting process memory during database outages.
   - `STREAM_QUEUE_MAXSIZE` (env `SSE_QUEUE_MAXSIZE`): Drops oldest SSE frames for slow readers to avoid lagging tails.

3. **Batch Flushing**:
   - `save_batch()` writes to `user_activity_events` when `add_to_batch()` sees `KAFKA_BATCH_SIZE` events buffered, and `periodic_flusher()` (`kafka_stream.py:966-970`) calls it every `KAFKA_BATCH_TIMEOUT` seconds regardless.
   - A recoverable database error (`OperationalError`, `InterfaceError`) puts the batch back with `_return_to_buffer()` (`:647`): prepended, so order holds, and trimmed from the oldest end at `MAX_BUFFERED_EVENTS`. It is retried on the next flush, not on a backoff schedule. Any other write error drops the batch and counts it.
   - `KAFKA_RECONNECT_SECONDS` is the consumer's fixed wait before reconnecting after the broker loop ends (`:914`); it has nothing to do with flush retries.

## Verification Commands

- Run the ingest buffer, simulator and activity-event tests (a failure must fail the run):
  ```bash
  PYTHONPATH=. pytest tests/backend/unit/test_ingest_buffer.py tests/backend/unit/test_pipeline_simulation.py tests/backend/integration/test_activity_events.py
  ```
- Manual broker experiments and command references live in `scripts/kafka-poc.ipynb`, `scripts/kafka-commands.md`, `scripts/rabbitmq-poc.ipynb`, and `scripts/rabbitmq-commands.md`; they are intentional standalone lab assets, not part of the automated test suite, and must not be pruned as dead code.

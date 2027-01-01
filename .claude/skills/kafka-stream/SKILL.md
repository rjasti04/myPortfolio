---
name: kafka-stream
description: "Use when editing server/services/kafka_stream.py: aiokafka producer/consumer, in-memory simulator, buffer caps, batched flush to PostgreSQL."
---

# Kafka Streaming Service (`kafka-stream`)

Guidance for maintaining and testing the async Kafka ingest pipeline in `server/services/kafka_stream.py`.

## Core Architecture

1. **Dual Mode Operation**:
   - **Configured Broker**: When `KAFKA_BOOTSTRAP_SERVERS` is provided, connects via `aiokafka.AIOKafkaProducer` and `aiokafka.AIOKafkaConsumer`.
   - **Simulated In-Memory Mode**: When unconfigured (e.g. local dev, test environments), activates an in-memory queue that mimics partition offsets, lag sampling, and consumer groups.

2. **Buffer Safety**:
   - `MAX_BUFFERED_EVENTS`: Hard ceiling (default 10,000) on pending writes. When the buffer is full, oldest events are dropped rather than exhausting process memory during database outages.
   - `STREAM_QUEUE_MAXSIZE` (env `SSE_QUEUE_MAXSIZE`): Drops oldest SSE frames for slow readers to avoid lagging tails.

3. **Batch Flushing**:
   - Batches flush to `user_activity_events` based on `KAFKA_BATCH_SIZE` or `KAFKA_BATCH_TIMEOUT`.
   - Retries return unwritten items to the buffer with exponential backoff (`KAFKA_RECONNECT_SECONDS`).

## Verification Commands

- Run the ingest buffer, simulator and activity-event tests (a failure must fail the run):
  ```bash
  PYTHONPATH=. pytest tests/backend/unit/test_ingest_buffer.py tests/backend/unit/test_pipeline_simulation.py tests/backend/integration/test_activity_events.py
  ```
- Manual broker experiments and command references live in `scripts/kafka-poc.ipynb`, `scripts/kafka-commands.md`, `scripts/rabbitmq-poc.ipynb`, and `scripts/rabbitmq-commands.md`; they are intentional standalone lab assets, not part of the automated test suite, and must not be pruned as dead code.

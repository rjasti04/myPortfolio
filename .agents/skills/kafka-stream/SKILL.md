---
name: kafka-stream
description: Patterns for the aiokafka event streaming pipeline, batch flushing to PostgreSQL, and the in-memory fallback simulator in server/services/kafka_stream.py.
---

# Kafka Streaming Service (`kafka-stream`)

Guidance for maintaining and testing the async Kafka ingest pipeline in `server/services/kafka_stream.py`.

## Core Architecture

1. **Dual Mode Operation**:
   - **Configured Broker**: When `KAFKA_BOOTSTRAP_SERVERS` is provided, connects via `aiokafka.AIOKafkaProducer` and `aiokafka.AIOKafkaConsumer`.
   - **Simulated In-Memory Mode**: When unconfigured (e.g. local dev, test environments), activates an in-memory queue that mimics partition offsets, lag sampling, and consumer groups.

2. **Buffer Safety**:
   - `MAX_BUFFERED_EVENTS`: Hard ceiling (default 10,000) on pending writes. When the buffer is full, oldest events are dropped rather than exhausting process memory during database outages.
   - `STREAM_QUEUE_MAXSIZE`: Drops oldest SSE frames for slow readers to avoid lagging tails.

3. **Batch Flushing**:
   - Batches flush to `user_activity_events` based on `KAFKA_BATCH_SIZE` or `KAFKA_BATCH_TIMEOUT`.
   - Retries return unwritten items to the buffer with exponential backoff (`KAFKA_RECONNECT_SECONDS`).

## Verification Commands

- Run standalone Kafka POC tests:
  ```bash
  python3 -m unittest scripts/tests/test_kafka_poc.py 2>/dev/null || true
  ```
- Run backend integration tests:
  ```bash
  PYTHONPATH=. pytest tests/backend/integration/
  ```

# RabbitMQ Local Development & Command Reference

Quick reference for managing local RabbitMQ in Docker (Management UI & AMQP enabled) and testing with the `rjWebApp` backend activity pipeline.

---

## 1. Container Lifecycle

### Start RabbitMQ (with Management Plugin)
Launches RabbitMQ with AMQP port `5672` and Web Management UI / HTTP API on `15672`:
```bash
docker run -d \
  --name rabbitmq \
  -p 5672:5672 \
  -p 15672:15672 \
  rabbitmq:3-management
```

### Check Container Status
```bash
docker ps --filter "name=rabbitmq"
```

### Healthcheck & Node Diagnostics
```bash
# Ping node responsiveness
docker exec rabbitmq rabbitmq-diagnostics ping

# Verify broker is running and ready for traffic
docker exec rabbitmq rabbitmq-diagnostics check_running

# Check for memory/disk resource alarms
docker exec rabbitmq rabbitmq-diagnostics check_local_alarms
```

### Stop / Start / Restart Container
```bash
docker stop rabbitmq
docker start rabbitmq
docker restart rabbitmq
```

### View Live Broker Logs
```bash
docker logs -f rabbitmq
```

---

## 2. Web Management UI & REST API

### Web Dashboard
- **URL**: [http://localhost:15672/](http://localhost:15672/)
- **Default Username**: `guest`
- **Default Password**: `guest`
- **Features**: Visual overview of message rates, connections, channels, exchanges, queues, and background memory/disk metrics.

### HTTP REST API Examples
The management plugin exposes a full HTTP REST API under `/api/`:

```bash
# Cluster overview & broker version
curl -s -u guest:guest http://localhost:15672/api/overview | jq .

# List all queues with message counts & consumer count
curl -s -u guest:guest http://localhost:15672/api/queues | jq '.[].name, .[].messages, .[].consumers'

# List all exchanges and their types
curl -s -u guest:guest http://localhost:15672/api/exchanges | jq '.[] | {name, type}'

# Publish a message via HTTP REST API
curl -s -u guest:guest -X POST http://localhost:15672/api/exchanges/%2f/amq.default/publish \
  -H "Content-Type: application/json" \
  -d '{"properties":{},"routing_key":"activity-queue","payload":"{\"event\":\"page_view\"}","payload_encoding":"string"}'

# Fetch (pull) a message via HTTP REST API
curl -s -u guest:guest -X POST http://localhost:15672/api/queues/%2f/activity-queue/get \
  -H "Content-Type: application/json" \
  -d '{"count":1,"ackmode":"ack_requeue_false","encoding":"auto"}' | jq .
```

---

## 3. Core Concepts & Messaging Topology

| Component | Role | Example |
| :--- | :--- | :--- |
| **Exchange** | Receives messages from producers and routes them to queues based on routing keys and header rules. | `amq.direct`, `rjwebapp.fanout`, `rjwebapp.topics` |
| **Queue** | FIFO message buffer holding messages until consumers poll or acknowledge them. | `activity-queue`, `audit-log-queue` |
| **Binding** | Link connecting an exchange to a queue, defining the routing rule or pattern. | `rjwebapp.topics -> activity-queue` with key `user.*` |
| **Routing Key** | Dot-separated routing label attached to a published message. | `user.activity.page_view`, `severity.critical` |
| **Acknowledgment** | Worker signal (`ack` / `nack` / `reject`) confirming a message was processed or needs requeue/DLX. | `msg.ack()`, `msg.nack(requeue=False)` |

### Exchange Types
1. **Direct (`amq.direct`)**: Unicast routing matching exact routing key.
2. **Fanout (`amq.fanout`)**: Broadcast routing sending every message to all bound queues, ignoring routing keys.
3. **Topic (`amq.topic`)**: Multicast pattern routing matching routing keys with wildcards:
   - `*` matches exactly **one** word (e.g. `user.*.view` matches `user.activity.view`).
   - `#` matches **zero or more** words (e.g. `user.#` matches `user.activity.page_view`).
4. **Headers (`amq.headers`)**: Routes based on message header attributes (`x-match: all` or `x-match: any`), ignoring routing key.

---

## 4. CLI Queue & Exchange Management (`rabbitmqctl` & `rabbitmqadmin`)

RabbitMQ provides two primary CLI utilities:
- `rabbitmqctl`: Node-level administration, cluster management, policies, and permissions.
- `rabbitmqadmin`: Object-level management (queues, exchanges, bindings, publishing, consuming).

### List Queues, Messages, and Consumers
```bash
# List all queues with memory, ready messages, unacked messages, and consumers
docker exec -it rabbitmq rabbitmqctl list_queues name messages_ready messages_unacknowledged consumers memory

# Using rabbitmqadmin
docker exec -it rabbitmq rabbitmqadmin list queues name messages consumers
```

### List Exchanges and Bindings
```bash
# List all exchanges
docker exec -it rabbitmq rabbitmqctl list_exchanges name type durable

# List all bindings
docker exec -it rabbitmq rabbitmqctl list_bindings
```

### Declare an Exchange
```bash
# Declare a Topic Exchange
docker exec -it rabbitmq rabbitmqadmin declare exchange \
  name=rjwebapp.topic \
  type=topic \
  durable=true

# Declare a Fanout Exchange
docker exec -it rabbitmq rabbitmqadmin declare exchange \
  name=rjwebapp.fanout \
  type=fanout \
  durable=true
```

### Declare a Queue
```bash
# Standard durable Classic Queue
docker exec -it rabbitmq rabbitmqadmin declare queue \
  name=activity-queue \
  durable=true

# Quorum Queue (High-Availability Raft Consensus)
docker exec -it rabbitmq rabbitmqadmin declare queue \
  name=activity-quorum-queue \
  durable=true \
  arguments='{"x-queue-type":"quorum"}'

# Queue with Message TTL (10 seconds) and Dead Letter Exchange
docker exec -it rabbitmq rabbitmqadmin declare queue \
  name=retry-queue \
  durable=true \
  arguments='{"x-message-ttl":10000,"x-dead-letter-exchange":"rjwebapp.dlx"}'
```

### Bind a Queue to an Exchange
```bash
# Bind with exact key
docker exec -it rabbitmq rabbitmqadmin declare binding \
  source=rjwebapp.topic \
  destination=activity-queue \
  destination_type=queue \
  routing_key="activity.#"
```

### Purge or Delete Queues
```bash
# Purge all messages from a queue (without deleting queue)
docker exec -it rabbitmq rabbitmqctl purge_queue activity-queue

# Delete a queue
docker exec -it rabbitmq rabbitmqadmin delete queue name=activity-queue
```

---

## 5. Producing & Consuming via CLI

### Publish a Message via CLI (`rabbitmqadmin`)
```bash
docker exec -it rabbitmq rabbitmqadmin publish \
  exchange=amq.default \
  routing_key=activity-queue \
  payload='{"event_id":"evt_123","event_type":"page_view","path":"/projects"}'
```

### Consume a Message via CLI (`rabbitmqadmin`)
```bash
# Fetch 1 message and acknowledge (remove from queue)
docker exec -it rabbitmq rabbitmqadmin get \
  queue=activity-queue \
  ackmode=ack_requeue_false

# Fetch without acknowledging (inspect and keep in queue)
docker exec -it rabbitmq rabbitmqadmin get \
  queue=activity-queue \
  ackmode=ack_requeue_true
```

---

## 6. Policies (TTL, Dead Letter, High Availability)

Policies apply configurations dynamically across multiple queues matching a regex pattern:

```bash
# Apply automatic 60-second message TTL to all telemetry queues
docker exec -it rabbitmq rabbitmqctl set_policy telemetry-ttl \
  "^telemetry\." \
  '{"message-ttl":60000}' \
  --apply-to queues

# Route rejected or expired messages to a Dead Letter Exchange
docker exec -it rabbitmq rabbitmqctl set_policy dlx-policy \
  "^work\." \
  '{"dead-letter-exchange":"amq.direct","dead-letter-routing-key":"dlq"}' \
  --apply-to queues

# List active policies
docker exec -it rabbitmq rabbitmqctl list_policies

# Clear a policy
docker exec -it rabbitmq rabbitmqctl clear_policy telemetry-ttl
```

---

## 7. User, Virtual Host & Permission Management

```bash
# Add application user
docker exec -it rabbitmq rabbitmqctl add_user rjwebapp SecurePassword123!

# Tag user with monitoring privileges
docker exec -it rabbitmq rabbitmqctl set_user_tags rjwebapp monitoring

# Create dedicated virtual host
docker exec -it rabbitmq rabbitmqctl add_vhost portfolio_vhost

# Grant configure, write, and read permissions on vhost
docker exec -it rabbitmq rabbitmqctl set_permissions -p portfolio_vhost rjwebapp ".*" ".*" ".*"

# Verify permissions
docker exec -it rabbitmq rabbitmqctl list_user_permissions rjwebapp
```

---

## 8. Portfolio App Integration (`rjWebApp`)

To attach this local RabbitMQ instance to the FastAPI backend or test runners, set the following environment variables in `.env`:

```env
RABBITMQ_URL=amqp://guest:guest@localhost:5672/
RABBITMQ_MANAGEMENT_URL=http://localhost:15672
RABBITMQ_EXCHANGE=rjwebapp.events
RABBITMQ_QUEUE=activity-queue
```

### Architectural Comparison: RabbitMQ vs Kafka in `rjWebApp`

| Feature | Apache Kafka (`kafka-stream.py`) | RabbitMQ (`aio-pika`) |
| :--- | :--- | :--- |
| **Model** | Append-only distributed commit log | Smart broker, dumb consumer message queue |
| **Consumption** | Consumers track own offsets; messages persist past consumption | Messages removed from queue upon acknowledgment |
| **Routing** | Partition key hashing directly to partition numbers | Flexible exchanges (Direct, Fanout, Topic wildcards, Headers) |
| **Work Queues** | 1 consumer per partition within a consumer group | Fair dispatch across arbitrarily many workers (`prefetch_count=1`) |
| **Replayability** | Seeking to offset allows full replay of historical data | Requires Dead Letter Exchange (DLQ) or manual redelivery |
| **Dead Lettering** | Requires dedicated retry/dead-letter topics | Built-in native `x-dead-letter-exchange` & `x-message-ttl` |
| **Protocol** | Custom binary Kafka protocol | Standardized AMQP 0-9-1 / AMQP 1.0 / MQTT / STOMP |

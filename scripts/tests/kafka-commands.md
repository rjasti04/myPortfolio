# Kafka Local Development & Command Reference

Quick reference for managing local Kafka in Docker (KRaft mode) and testing with the `rjWebApp` backend activity pipeline.

---

## 1. Container Lifecycle

### Start Kafka (KRaft mode, no ZooKeeper required)
```bash
docker run -d \
  --name kafka \
  -p 9092:9092 \
  apache/kafka:latest
```

### Check Container Status
```bash
docker ps --filter "name=kafka"
```

### Stop / Restart Container
```bash
docker stop kafka
docker start kafka
docker restart kafka
```

---

## 2. Topic Management

All CLI tools are bundled inside `/opt/kafka/bin/` within the `apache/kafka` container.

### List All Topics
```bash
docker exec -it kafka /opt/kafka/bin/kafka-topics.sh \
  --list \
  --bootstrap-server localhost:9092
```

### Create a Topic
```bash
docker exec -it kafka /opt/kafka/bin/kafka-topics.sh \
  --create \
  --topic kafka-poc \
  --bootstrap-server localhost:9092 \
  --partitions 3 \
  --replication-factor 1
```

### Describe a Topic (Partitions, ISR, Leader)
```bash
docker exec -it kafka /opt/kafka/bin/kafka-topics.sh \
  --describe \
  --topic kafka-poc \
  --bootstrap-server localhost:9092
```

### Delete a Topic
```bash
docker exec -it kafka /opt/kafka/bin/kafka-topics.sh \
  --delete \
  --topic kafka-poc \
  --bootstrap-server localhost:9092
```

### Check Topic Retention Policy
```bash
docker exec -it kafka /opt/kafka/bin/kafka-configs.sh \
  --describe \
  --entity-type topics \
  --entity-name kafka-poc \
  --all \
  --bootstrap-server localhost:9092 | grep -E "retention|cleanup"
```

### Alter Retention Policy (e.g., set to 1 hour = 3600000 ms)
```bash
docker exec -it kafka /opt/kafka/bin/kafka-configs.sh \
  --alter \
  --entity-type topics \
  --entity-name kafka-poc \
  --add-config retention.ms=3600000 \
  --bootstrap-server localhost:9092
```

---

## 3. Producing & Consuming Messages

### Produce Messages Interactively
Type messages and press Enter (Ctrl+C to exit):
```bash
docker exec -it kafka /opt/kafka/bin/kafka-console-producer.sh \
  --topic kafka-poc \
  --bootstrap-server localhost:9092
```

### Consume Messages from the Beginning
```bash
docker exec -it kafka /opt/kafka/bin/kafka-console-consumer.sh \
  --topic kafka-poc \
  --from-beginning \
  --bootstrap-server localhost:9092
```

### Consume with Timestamps and Partition Keys
```bash
docker exec -it kafka /opt/kafka/bin/kafka-console-consumer.sh \
  --topic kafka-poc \
  --from-beginning \
  --property print.timestamp=true \
  --property print.key=true \
  --bootstrap-server localhost:9092
```

---

## 4. Consumer Groups & Lag Monitoring

### List Consumer Groups
```bash
docker exec -it kafka /opt/kafka/bin/kafka-consumer-groups.sh \
  --list \
  --bootstrap-server localhost:9092
```

### Describe Consumer Group & Lag
```bash
docker exec -it kafka /opt/kafka/bin/kafka-consumer-groups.sh \
  --describe \
  --group activity-dashboard \
  --bootstrap-server localhost:9092
```

```bash
docker exec -it kafka /opt/kafka/bin/kafka-consumer-groups.sh \
  --bootstrap-server localhost:9092 \
  --describe \
  --group activity-dashboard
```

---

## 5. Portfolio App Integration (`rjWebApp`)

To attach this local Kafka instance to the FastAPI backend, set the following in `.env`:

```env
KAFKA_BOOTSTRAP_SERVERS=localhost:9092
KAFKA_TOPIC=kafka-poc
```

When configured, `server/services/kafka_stream.py` connects to this broker directly instead of running in simulated/bypass mode.

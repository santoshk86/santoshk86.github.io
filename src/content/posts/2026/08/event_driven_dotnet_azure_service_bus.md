---
title: "Event-Driven .NET on Azure Service Bus: Sessions, Dead-Letter Queues, Retries, and Idempotent Consumers"
pubDatetime: 2026-08-18T12:00:00Z
description: "Earlier articles introduced messaging and the outbox pattern in general terms. This article applies them to a managed broker."
series: cloud-native-dotnet10
tags:
  - dotnet
  - dotnet10
  - cloud
  - azure
  - messaging
  - service-bus
  - distributed-systems
  - advanced
---

Earlier articles introduced messaging and the outbox pattern in general terms. This article applies them to a managed broker. Azure Service Bus provides durable queues, topics, sessions, duplicate detection, and dead-lettering. Those features make reliable processing possible, but they do not make it automatic: the consumer still decides when work is complete, what to retry, and how to handle duplicates.

Choose queues or topics
------
```text
one logical consumer per message -> queue
several independent subscribers  -> topic with subscriptions
```

Use queues for commands such as `CapturePayment`. Use topics for events such as `OrderPlaced`, where billing, shipping, and analytics each react independently. Subscription filters let each consumer receive only relevant events without the publisher knowing who listens.

Publish with stable identifiers
------
```csharp
public sealed class OrderEventsPublisher(ServiceBusClient client)
{
    private readonly ServiceBusSender _sender = client.CreateSender("order-events");

    public Task PublishAsync(OrderPlaced evt, CancellationToken ct)
    {
        var message = new ServiceBusMessage(BinaryData.FromObjectAsJson(evt))
        {
            MessageId = evt.EventId.ToString(),
            Subject = nameof(OrderPlaced),
            ContentType = "application/json",
            CorrelationId = evt.CorrelationId
        };
        message.ApplicationProperties["schemaVersion"] = 1;

        return _sender.SendMessageAsync(message, ct);
    }
}
```

`MessageId` must be derived from the business event, not generated per send attempt. With duplicate detection enabled on the entity, the broker drops a resend with the same ID within the detection window. Senders are thread-safe; create one per entity and reuse it.

Publish through the outbox when state changes
------
Sending a message and committing a database transaction are two operations. If the process fails between them, either the event is lost or it describes a change that never happened. Write the event to an outbox table in the same transaction, then let a background dispatcher send it. The stable `MessageId` makes dispatcher retries safe.

Process with explicit settlement
------
```csharp
public sealed class PaymentConsumer(
    ServiceBusClient client,
    IServiceScopeFactory scopes,
    ILogger<PaymentConsumer> logger) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        await using var processor = client.CreateProcessor("payments", new ServiceBusProcessorOptions
        {
            AutoCompleteMessages = false,
            MaxConcurrentCalls = 8,
            PrefetchCount = 16,
            MaxAutoLockRenewalDuration = TimeSpan.FromMinutes(5)
        });

        processor.ProcessMessageAsync += HandleAsync;
        processor.ProcessErrorAsync += args =>
        {
            logger.LogError(args.Exception, "Service Bus error on {Entity}", args.EntityPath);
            return Task.CompletedTask;
        };

        await processor.StartProcessingAsync(stoppingToken);
        try { await Task.Delay(Timeout.Infinite, stoppingToken); }
        catch (OperationCanceledException) { }
        await processor.StopProcessingAsync();
    }

    private async Task HandleAsync(ProcessMessageEventArgs args)
    {
        await using var scope = scopes.CreateAsyncScope();
        var handler = scope.ServiceProvider.GetRequiredService<CapturePaymentHandler>();

        try
        {
            var command = args.Message.Body.ToObjectFromJson<CapturePayment>()!;
            await handler.HandleAsync(command, args.Message.MessageId, args.CancellationToken);
            await args.CompleteMessageAsync(args.Message);
        }
        catch (InvalidMessageException ex)
        {
            await args.DeadLetterMessageAsync(args.Message,
                deadLetterReason: "InvalidMessage",
                deadLetterErrorDescription: ex.Message);
        }
    }
}
```

Unhandled exceptions abandon the message, making it available for redelivery. After `MaxDeliveryCount` attempts the broker moves it to the dead-letter queue automatically. Dead-letter permanent failures immediately; retrying a malformed message ten times only delays the signal.

Create a dependency-injection scope per message so scoped services such as `DbContext` are not shared across concurrent messages.

Make handlers idempotent
------
Service Bus delivers at least once. A lock can expire during slow processing, or completion can fail after the work succeeded. The handler must tolerate seeing the same message again.

```csharp
public async Task HandleAsync(CapturePayment command, string messageId, CancellationToken ct)
{
    if (await _db.ProcessedMessages.AnyAsync(m => m.MessageId == messageId, ct))
        return;

    var payment = await _db.Payments.SingleAsync(p => p.Id == command.PaymentId, ct);
    payment.Capture(command.Amount);

    _db.ProcessedMessages.Add(new ProcessedMessage(messageId, DateTimeOffset.UtcNow));
    await _db.SaveChangesAsync(ct);
}
```

Recording the message ID and the state change in one transaction, protected by a unique index, makes duplicate processing a no-op. External side effects such as payment providers need their own idempotency keys.

Use sessions for ordered work
------
Service Bus does not guarantee order across a queue processed concurrently. When messages for one entity must be processed in sequence, set `SessionId` to the entity key and enable sessions on the queue.

```csharp
message.SessionId = order.Id.ToString();

var processor = client.CreateSessionProcessor("order-updates", new ServiceBusSessionProcessorOptions
{
    MaxConcurrentSessions = 16,
    MaxConcurrentCallsPerSession = 1,
    AutoCompleteMessages = false
});
```

Messages within a session are delivered in order to one consumer at a time, while different sessions run in parallel. Choose session keys with enough cardinality; one hot session limits throughput to a single consumer.

Retry with intent
------
Three retry layers exist and should be designed together:

1. the SDK retries transient broker communication failures
2. the handler may retry a short transient dependency failure in-process
3. redelivery retries the whole message after abandonment

For longer back-off, schedule a copy of the message for later and complete the original, rather than holding the lock while waiting. Always keep a bound so poison messages eventually reach the dead-letter queue.

Operate the dead-letter queue
------
A dead-letter queue is an operational queue, not a trash can. Every dead-lettered message needs an owner and a decision:

- fix the code or data and resubmit
- discard with a recorded reason
- compensate the business process manually

Alert on dead-letter count and age. Build a small tool that inspects, resubmits, or exports dead-lettered messages with an audit trail instead of giving operators broad portal access.

Version message contracts
------
Messages outlive deployments. Add fields in a backward-compatible way, include a schema version, and keep consumers tolerant of unknown properties. When a breaking change is unavoidable, publish to a new subject or topic and run old and new consumers side by side until the old stream drains.

Observe the flow
------
The Azure SDK participates in distributed tracing, linking the send and process spans through message properties. Track queue length, active message age, dead-letter count, processing duration, and completion versus abandonment rate. Message age is usually the best indicator of user impact.

Common mistakes to avoid
------
Watch for these issues:

- generating a new `MessageId` on every send attempt
- completing messages automatically before the work commits
- assuming exactly-once delivery
- sharing a `DbContext` across concurrent messages
- retrying permanent failures until `MaxDeliveryCount`
- using one session key for all messages
- ignoring the dead-letter queue until it is full

A managed broker removes the work of running infrastructure, not the work of designing reliable consumers. Stable identifiers, explicit settlement, idempotent handlers, and an owned dead-letter process make event-driven .NET systems recover predictably.

------------------------------------------------------------------------

**Next Article:** Zero-Downtime Database Changes with EF Core: Expand and Contract, Migration Bundles, and Rollback

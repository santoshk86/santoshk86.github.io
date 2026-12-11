---
title: "Secretless .NET Services: Managed Identity, Workload Identity, Key Vault, and Passwordless Data Access"
pubDatetime: 2026-08-17T12:00:00Z
description: "The safest secret is the one that does not exist. Connection strings with passwords, storage account keys, and client secrets end up in configuration files, pipeline variables, logs, and screenshots."
series: cloud-native-dotnet10
tags:
  - dotnet
  - dotnet10
  - aspnetcore
  - cloud
  - azure
  - security
  - identity
  - advanced
---

The safest secret is the one that does not exist. Connection strings with passwords, storage account keys, and client secrets end up in configuration files, pipeline variables, logs, and screenshots. Cloud platforms can instead give each workload an identity and let it request short-lived tokens. A .NET service then authenticates to databases, queues, and vaults without holding a long-lived credential.

Understand the identity chain
------
A secretless call has three parts:

```text
platform   -> proves which workload is running (managed or workload identity)
token      -> short-lived, audience-specific access token
resource   -> authorizes the identity through role assignments
```

The application never sees a password. It asks a credential for a token, and the Azure SDK client attaches it to each request and refreshes it before expiry.

Pick the right identity type
------
- **System-assigned managed identity** is tied to one resource and deleted with it. It suits a single app with its own permissions.
- **User-assigned managed identity** is an independent resource. It can be created before the app, granted roles in infrastructure code, and shared deliberately by replicas or slots.
- **Workload identity on Kubernetes** federates a Kubernetes service account with a managed identity or app registration, so pods receive tokens without node-level identities.

User-assigned identities usually fit infrastructure-as-code workflows best, because role assignments can be created before the first deployment.

Choose credentials explicitly
------
`DefaultAzureCredential` tries several sources in order. It is convenient on developer machines, but in production its fallback chain can hide misconfiguration and add startup latency. Select the expected credential per environment.

```csharp
TokenCredential credential = builder.Environment.IsDevelopment()
    ? new AzureCliCredential()
    : new WorkloadIdentityCredential();

builder.Services.AddSingleton(credential);
```

On AKS, the workload identity webhook injects the client ID, tenant ID, and federated token file into the pod, and `WorkloadIdentityCredential` reads them. On App Service or Container Apps, use `ManagedIdentityCredential` configured with the user-assigned client ID.

Register Azure clients once
------
`Microsoft.Extensions.Azure` integrates SDK clients with dependency injection and configuration.

```csharp
builder.Services.AddAzureClients(clients =>
{
    clients.AddServiceBusClientWithNamespace(
        builder.Configuration["ServiceBus:FullyQualifiedNamespace"]);

    clients.AddBlobServiceClient(
        new Uri(builder.Configuration["Storage:BlobEndpoint"]!));

    clients.UseCredential(credential);
});
```

SDK clients are thread-safe and designed to be long-lived. Register them as singletons and inject them; do not create a new client per request.

Load remaining secrets from Key Vault
------
Some values cannot be replaced by identity, such as third-party API keys. Store them in Key Vault and load them through configuration.

```csharp
builder.Configuration.AddAzureKeyVault(
    new Uri(builder.Configuration["KeyVault:Uri"]!),
    credential,
    new AzureKeyVaultConfigurationOptions
    {
        ReloadInterval = TimeSpan.FromMinutes(30)
    });
```

Key Vault secret names cannot contain colons, so use `--` as the hierarchy separator: a secret named `Payments--ApiKey` binds to `Payments:ApiKey`. Grant the identity the **Key Vault Secrets User** role on that vault only. Use a separate vault per application and environment so access stays narrow.

Reload intervals let rotated secrets reach running services, but bound options must use `IOptionsMonitor<T>` to observe changes.

Connect to SQL without a password
------
Microsoft.Data.SqlClient supports Microsoft Entra authentication directly in the connection string.

```json
{
  "ConnectionStrings": {
    "Orders": "Server=tcp:sql-orders-prod.database.windows.net;Database=orders;Authentication=Active Directory Managed Identity;User Id=<user-assigned-client-id>;Encrypt=True"
  }
}
```

Create a contained database user for the identity and grant only the roles the application needs:

```sql
CREATE USER [id-orders-api-prod] FROM EXTERNAL PROVIDER;
ALTER ROLE db_datareader ADD MEMBER [id-orders-api-prod];
ALTER ROLE db_datawriter ADD MEMBER [id-orders-api-prod];
```

Migrations need schema-change rights. Run them with a separate deployment identity instead of granting `db_owner` to the runtime identity.

Configure workload identity on Kubernetes
------
```yaml
apiVersion: v1
kind: ServiceAccount
metadata:
  name: orders-api
  annotations:
    azure.workload.identity/client-id: "<user-assigned-client-id>"
---
apiVersion: apps/v1
kind: Deployment
spec:
  template:
    metadata:
      labels:
        azure.workload.identity/use: "true"
    spec:
      serviceAccountName: orders-api
```

The federated credential on the managed identity must match the cluster's OIDC issuer, namespace, and service account name. A mismatch produces an authentication error that names the subject, which is the first thing to compare when troubleshooting.

Develop locally with the same code path
------
Developers sign in with the Azure CLI or their IDE and receive their own roles in development resources. The application code is identical; only the credential differs.

Avoid the shortcut of copying production connection strings or keys to local secrets. It defeats the model and spreads the very credentials the design removed.

Disable the old path
------
Secretless access only reduces risk once key-based access is turned off:

- disable local authentication on Service Bus, Event Hubs, and Cosmos DB
- disable shared key access on storage accounts
- require Microsoft Entra-only authentication on Azure SQL
- remove leftover connection strings from configuration and pipelines

Do this per resource after confirming every client uses identity. Resource logs show which authentication method callers use.

Observe and audit access
------
Send Key Vault and data-plane diagnostic logs to the central workspace. Alert on denied access, unexpected identities, and spikes in secret reads. In the application, log the identity client ID at startup, never tokens.

Common mistakes to avoid
------
Watch for these issues:

- relying on `DefaultAzureCredential` fallbacks in production
- creating SDK clients per request
- granting Contributor or `db_owner` to runtime identities
- sharing one Key Vault across unrelated applications
- leaving shared-key access enabled after migrating to identity
- running migrations with the application's runtime identity
- logging access tokens while debugging authentication

Secretless design moves trust from copied strings to platform-issued identity. With explicit credentials, narrow roles, and key-based access disabled, a leaked configuration file no longer leaks access.

------------------------------------------------------------------------

**Next Article:** Event-Driven .NET on Azure Service Bus: Sessions, Dead-Letter Queues, Retries, and Idempotent Consumers

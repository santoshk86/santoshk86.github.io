---
title: "Infrastructure as Code for .NET Platforms: Bicep Modules, Environments, What-If, and Policy"
pubDatetime: 2026-08-16T12:00:00Z
description: "A service is only as reproducible as the environment it runs in."
series: cloud-native-dotnet10
tags:
  - dotnet
  - cloud
  - azure
  - bicep
  - infrastructure-as-code
  - cicd
  - advanced
---

A service is only as reproducible as the environment it runs in. When databases, networks, identities, and container hosts are created by hand, environments drift, reviews miss changes, and recovery depends on someone remembering which portal setting mattered. Infrastructure as code makes the platform a versioned, reviewed artifact, just like the application.

This article uses Bicep for Azure examples. The same principles apply to Terraform, Pulumi, or other declarative tools.

Decide what belongs in infrastructure code
------
Infrastructure code should own resources whose lifecycle is longer than one deployment:

- resource groups, networks, and private endpoints
- container hosting environments and registries
- databases, caches, queues, and storage accounts
- managed identities and role assignments
- Key Vaults and diagnostic settings
- alerts, dashboards, and budgets

Application releases should not recreate these resources. Keep infrastructure deployment and application deployment as separate pipeline stages with separate permissions, even when they live in the same repository.

Compose small modules
------
A module should represent one meaningful capability with a clear contract.

```bicep
// modules/service-bus.bicep
@description('Short environment name such as dev, test, or prod.')
param environmentName string
param location string = resourceGroup().location

@allowed(['Standard', 'Premium'])
param sku string = 'Standard'

resource namespace 'Microsoft.ServiceBus/namespaces@2022-10-01-preview' = {
  name: 'sb-orders-${environmentName}'
  location: location
  sku: { name: sku }
  properties: {
    disableLocalAuth: true
    minimumTlsVersion: '1.2'
  }
}

resource ordersQueue 'Microsoft.ServiceBus/namespaces/queues@2022-10-01-preview' = {
  parent: namespace
  name: 'orders'
  properties: {
    maxDeliveryCount: 10
    deadLetteringOnMessageExpiration: true
    requiresDuplicateDetection: true
  }
}

output namespaceName string = namespace.name
output fullyQualifiedNamespace string = '${namespace.name}.servicebus.windows.net'
```

Note `disableLocalAuth: true`. Turning off shared access keys forces clients to use identity, which removes a class of leaked-secret incidents. Secure defaults belong in modules so every consumer inherits them.

Wire modules in an environment entry point
------
```bicep
// main.bicep
param environmentName string
param location string = resourceGroup().location

module identity 'modules/identity.bicep' = {
  name: 'identity'
  params: { environmentName: environmentName, location: location }
}

module bus 'modules/service-bus.bicep' = {
  name: 'service-bus'
  params: {
    environmentName: environmentName
    location: location
    sku: environmentName == 'prod' ? 'Premium' : 'Standard'
  }
}

module busAccess 'modules/service-bus-role.bicep' = {
  name: 'service-bus-role'
  params: {
    namespaceName: bus.outputs.namespaceName
    principalId: identity.outputs.principalId
  }
}
```

Pass outputs between modules instead of hardcoding resource names. That keeps dependencies explicit and lets the deployment engine order operations.

Keep environment differences in parameters
------
Environments should differ in size and scale, not in structure.

```bicep
// env/prod.bicepparam
using '../main.bicep'

param environmentName = 'prod'
param location = 'westeurope'
```

If production has a private endpoint and test does not, production-only failures will surface for the first time in production. Prefer smaller SKUs in lower environments over missing components.

Grant least privilege in code
------
Role assignments are infrastructure. Define them next to the resource they protect.

```bicep
param namespaceName string
param principalId string

resource namespace 'Microsoft.ServiceBus/namespaces@2022-10-01-preview' existing = {
  name: namespaceName
}

var serviceBusDataReceiver = '4f6d3b9b-027b-4f4c-9142-0e5a2a2247e0'

resource receiverRole 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: namespace
  name: guid(namespace.id, principalId, serviceBusDataReceiver)
  properties: {
    principalId: principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', serviceBusDataReceiver)
  }
}
```

Scope assignments to the narrowest resource, use data-plane roles rather than Owner or Contributor, and derive the assignment name deterministically with `guid()` so redeployments are idempotent.

Preview every change
------
Run validation and a what-if preview in pull requests.

```bash
az bicep lint --file infra/main.bicep

az deployment group what-if \
  --resource-group rg-orders-prod \
  --template-file infra/main.bicep \
  --parameters infra/env/prod.bicepparam
```

Post the what-if summary to the pull request. Reviewers should look closely at deletions, replacements, SKU changes, network rule changes, and role assignments. A one-line parameter change can recreate a database.

Deploy from a pipeline identity
------
Use workload identity federation from CI to the cloud instead of long-lived client secrets. Give the infrastructure pipeline rights to deploy infrastructure, and the application pipeline rights only to update its container app or deployment.

Protect production with environment approvals in the CI system. The approval should review the what-if output, not just the commit message.

Control drift and deletion
------
Drift happens when someone changes a resource outside the code. Detect it by running what-if on a schedule against each environment and alerting when the plan is not empty.

Protect stateful resources from accidental deletion with resource locks, soft delete, and purge protection on Key Vault. Deployment stacks can manage a set of resources together and deny changes made outside the stack.

Enforce guardrails with policy
------
Code review catches mistakes in one repository. Policy enforces rules across all of them:

- only approved regions
- no public network access for data services
- diagnostic settings sent to the central workspace
- required tags for owner and cost center
- local authentication disabled where identity is supported

Start policies in audit mode, fix existing violations, then switch to deny. Policies that block deployments without a clear message cause teams to look for workarounds.

Connect infrastructure outputs to the application
------
Applications need endpoints and identity client IDs, not secrets. Emit them as outputs and pass them to the application deployment as configuration.

```json
{
  "ServiceBus": {
    "FullyQualifiedNamespace": "sb-orders-prod.servicebus.windows.net"
  }
}
```

The .NET application reads this through ordinary options binding and authenticates with its managed identity. The next article covers that identity flow in detail.

Common mistakes to avoid
------
Watch for these issues:

- creating production resources by hand and importing them later
- copying templates per environment instead of using parameters
- assigning Contributor to application identities
- merging infrastructure changes without reviewing the what-if output
- storing deployment credentials as long-lived pipeline secrets
- leaving stateful resources without locks or soft delete
- enforcing policies in deny mode before auditing existing resources

Infrastructure as code turns environments into reviewable, repeatable artifacts. When modules carry secure defaults, permissions live beside resources, and every change is previewed, the platform becomes as predictable as the application code running on it.

------------------------------------------------------------------------

**Next Article:** Secretless .NET Services: Managed Identity, Workload Identity, Key Vault, and Passwordless Data Access

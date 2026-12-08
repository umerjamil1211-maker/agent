@extends('macwill.layout')

@section('title', 'LinkedIn leads')

@section('content')
<p class="eyebrow">Lead Sync connector</p>
<h1>LinkedIn leads</h1>
<p class="muted">Importing a LinkedIn submission never qualifies a prospect, never grants outreach consent,
never starts paid AI and never sends email. Use the audited research request afterwards if you want a draft.</p>

@if(!$configured)
<div class="notice warning"><strong>The connector is not active.</strong>
Set <code>MACWILL_LINKEDIN_ENABLED</code>, the client id and secret, and the registered HTTPS callback in the CRM
environment. No request is made while it is disabled.</div>
@endif

<div class="panel">
    <div class="bar">
        <h2>Connection</h2>
        <span class="badge">{{ $connection ? $connection->status : 'disconnected' }}</span>
    </div>
    @if($connection)
        <div class="fact"><span>Scopes</span>{{ $connection->scopes ?: '—' }}</div>
        <div class="fact"><span>Token expires</span>{{ $connection->expires_at_ms ? gmdate('Y-m-d H:i', intdiv($connection->expires_at_ms, 1000)) . ' UTC' : '—' }}</div>
        <div class="fact"><span>Connected by</span>{{ $connection->connected_by ?: '—' }}</div>
        <div class="fact"><span>Connection generation</span>{{ $connection->generation }}</div>
    @else
        <p class="muted">Nothing is connected yet.</p>
    @endif
    <div class="fact"><span>Registered callback</span><code>{{ $redirectUri ?: 'not configured' }}</code></div>
    <div class="fact"><span>Test leads only</span>{{ $testOnly ? 'yes' : 'no' }}</div>
    <div class="actions">
        <form method="post" action="{{ route('macwill.linkedin.connect') }}">@csrf<button type="submit">Connect LinkedIn</button></form>
        @if($connection && $connection->status !== 'disconnected')
            <form method="post" action="{{ route('macwill.linkedin.disconnect') }}">@csrf<button type="submit" class="danger">Disconnect</button></form>
        @endif
    </div>
</div>

<div class="panel">
    <h2>Verify an organization</h2>
    <p class="muted">Forms are read from LinkedIn and stored as immutable snapshots of the exact version that
    collects the answers. Nothing is enabled by listing them.</p>
    <form method="post" action="{{ route('macwill.linkedin.discover') }}">
        @csrf
        <label for="organizationUrn">Organization URN</label>
        <input id="organizationUrn" name="organizationUrn" placeholder="urn:li:organization:123456" required maxlength="190">
        <div class="actions"><button type="submit">List accessible forms</button></div>
    </form>
    @if(count($forms))
        <div class="table-wrap">
            <table>
                <thead><tr><th>Organization</th><th>Form</th><th>Version</th><th>Versioned URN</th><th>Fetched</th></tr></thead>
                <tbody>
                @foreach($forms as $form)
                    <tr>
                        <td><code>{{ $form->organization_urn }}</code></td>
                        <td>{{ $form->form_id }}</td>
                        <td>{{ $form->version_id }}</td>
                        <td><code>{{ $form->form_urn }}</code></td>
                        <td>{{ $form->fetched_at }}</td>
                    </tr>
                @endforeach
                </tbody>
            </table>
        </div>
    @endif
</div>

<div class="panel">
    <h2>Select a source</h2>
    <form method="post" action="{{ route('macwill.linkedin.source') }}">
        @csrf
        <label for="sourceOrganization">Organization URN</label>
        <input id="sourceOrganization" name="organizationUrn" required maxlength="190" placeholder="urn:li:organization:123456">
        <label for="leadType">Lead type</label>
        <select id="leadType" name="leadType">
            <option value="EVENT">EVENT (organization event forms)</option>
            <option value="COMPANY">COMPANY (existing page form)</option>
            <option value="ORGANIZATION_PRODUCT">ORGANIZATION_PRODUCT (existing product form)</option>
        </select>
        <label for="formUrn">Exact versioned form</label>
        <input id="formUrn" name="formUrn" required maxlength="190" list="verifiedForms"
               placeholder="urn:li:versionedLeadGenForm:(urn:li:leadGenForm:3162,1)">
        <datalist id="verifiedForms">
            @foreach($forms as $form)<option value="{{ $form->form_urn }}">{{ $form->organization_urn }}</option>@endforeach
        </datalist>
        <label for="importStartAt">Import submissions from (UTC)</label>
        <input id="importStartAt" name="importStartAt" type="datetime-local" required>
        <label class="check"><input type="hidden" name="enabled" value="0"><input type="checkbox" name="enabled" value="1" checked> Poll this source</label>
        <label class="check"><input type="hidden" name="testOnly" value="0"><input type="checkbox" name="testOnly" value="1" {{ $testOnly ? 'checked' : '' }}> Request test leads only</label>
        <div class="actions"><button type="submit">Save source</button></div>
    </form>
</div>

<div class="panel">
    <div class="bar">
        <h2>Sources</h2>
        <form method="post" action="{{ route('macwill.linkedin.sync') }}">@csrf<button type="submit" class="secondary">Queue a sync now</button></form>
    </div>
    @if(!count($sources))
        <p class="empty">No source is selected yet.</p>
    @else
        <div class="table-wrap">
            <table>
                <thead><tr><th>Organization</th><th>Type</th><th>Form</th><th>State</th><th>Last success</th><th>Next attempt</th><th>Watermark</th><th>Failures</th><th></th></tr></thead>
                <tbody>
                @foreach($sources as $source)
                    <tr>
                        <td><code>{{ $source->organization_urn }}</code></td>
                        <td>{{ $source->lead_type }}</td>
                        <td><code>{{ $source->form_urn }}</code></td>
                        <td>{{ $source->state }}{{ $source->pause_reason ? ' · ' . $source->pause_reason : '' }}</td>
                        <td>{{ $source->last_success_at ?: '—' }}</td>
                        <td>{{ $source->next_attempt_ms ? gmdate('Y-m-d H:i', intdiv($source->next_attempt_ms, 1000)) . ' UTC' : '—' }}</td>
                        <td>{{ $source->watermark_ms ? gmdate('Y-m-d H:i', intdiv($source->watermark_ms, 1000)) . ' UTC' : '—' }}</td>
                        <td>{{ $source->consecutive_failures }}</td>
                        <td>
                            <form method="post" action="{{ route('macwill.linkedin.retry', ['sourceId' => $source->id]) }}">
                                @csrf
                                <input type="hidden" name="note" value="Manual retry from the connector desk">
                                <button type="submit" class="secondary">Retry</button>
                            </form>
                        </td>
                    </tr>
                @endforeach
                </tbody>
            </table>
        </div>
    @endif
</div>

<div class="panel">
    <h2>Submissions</h2>
    <p class="muted">
        @foreach($counts as $outcome => $total)<span class="badge">{{ $outcome }}: {{ $total }}</span> @endforeach
    </p>
    @if(!count($submissions))
        <p class="empty">Nothing is waiting for a decision.</p>
    @else
        @foreach($submissions as $submission)
            <div class="reply">
                <div class="fact"><span>Submission key</span><code>{{ $submission->submission_key }}</code></div>
                <div class="fact"><span>Response</span>{{ $submission->response_id ?: '—' }}</div>
                <div class="fact"><span>Form</span><code>{{ $submission->form_urn }}</code></div>
                <div class="fact"><span>Submitted</span>{{ $submission->submitted_at_ms ? gmdate('Y-m-d H:i', intdiv($submission->submitted_at_ms, 1000)) . ' UTC' : '—' }}</div>
                <div class="fact"><span>Held because</span>{{ $submission->outcome_reason }}</div>
                <form method="post" action="{{ route('macwill.linkedin.resolve', ['key' => $submission->submission_key]) }}">
                    @csrf
                    <label for="action-{{ $submission->id }}">Action</label>
                    <select id="action-{{ $submission->id }}" name="action">
                        <option value="link">Link to an existing lead</option>
                        <option value="create">Create a new lead</option>
                        <option value="dismiss">Dismiss</option>
                    </select>
                    <label for="lead-{{ $submission->id }}">Existing lead id (link only)</label>
                    <input id="lead-{{ $submission->id }}" name="leadId" type="number" min="1">
                    <label class="check"><input type="hidden" name="acknowledgeDuplicates" value="0"><input type="checkbox" name="acknowledgeDuplicates" value="1"> I acknowledge that possible duplicates exist</label>
                    <label for="note-{{ $submission->id }}">Reason</label>
                    <input id="note-{{ $submission->id }}" name="note" required maxlength="1000">
                    <div class="actions"><button type="submit">Record decision</button></div>
                </form>
            </div>
        @endforeach
    @endif
</div>
@endsection

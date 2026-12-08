@extends('macwill.layout')
@section('title', 'Review desk')
@section('content')
<div class="eyebrow">Human judgment, at every send</div>
<div class="bar"><div><h1>The review desk.</h1><p class="muted">Research, evidence, and the next conversation. Nothing sends without your approval.</p></div><span class="badge">Transport: {{ config('macwill.mail_mode', 'disabled') }}</span></div>
@if(config('macwill.mail_mode', 'disabled') === 'disabled')<div class="notice warning">Sending is disabled. You can review drafts; enabling delivery requires explicit sender and business configuration.</div>@endif
<nav class="tabs" aria-label="Draft status">
@foreach(['pending' => 'To review', 'approved' => 'Approved', 'rejected' => 'Rejected', 'sent' => 'Sent', 'test_sent' => 'Test only', 'unknown' => 'Reconcile', 'cancelled' => 'Cancelled'] as $value => $label)
<a href="{{ route('macwill.review.index', ['status' => $value]) }}" @if($status === $value) aria-current="page" @endif>{{ $label }} · {{ $counts[$value] ?? 0 }}</a>
@endforeach
</nav>
<section class="panel" aria-labelledby="draft-heading"><h2 id="draft-heading">Outreach queue</h2>
@if($drafts->isEmpty())<div class="empty">No {{ str_replace('_', ' ', $status) }} drafts.<br><small>New evidence-backed drafts appear here when the Main Agent finishes qualification.</small></div>
@else<div class="table-wrap"><table><thead><tr><th scope="col">Recipient / subject</th><th scope="col">Version</th><th scope="col">Language</th><th scope="col">Last updated</th><th scope="col">Review</th></tr></thead><tbody>
@foreach($drafts as $draft)<tr><td><strong>{{ $draft->subject }}</strong><br><small>{{ $draft->recipient }}</small></td><td>v{{ $draft->version }}</td><td>{{ strtoupper($draft->language) }}</td><td>{{ $draft->updated_at }}</td><td><a href="{{ route('macwill.review.show', ['key' => $draft->draft_key]) }}">Open draft →</a></td></tr>@endforeach
</tbody></table></div>{{ $drafts->appends(['status' => $status])->links() }}@endif
</section>
<div class="grid section">
<section class="panel" aria-labelledby="handoff-heading"><div class="eyebrow">Sales handoff</div><h2 id="handoff-heading">Replies & opt-outs</h2>
<p class="muted">Linked replies stop pending outreach. Unmatched messages need manual identity review; the agent never guesses.</p>
@forelse($replies as $reply)<article class="reply"><div class="bar"><strong>{{ $reply->subject ?: 'No subject' }}</strong><span class="badge">{{ str_replace('_', ' ', $reply->kind) }}</span></div><small>{{ $reply->from_email }} · {{ $reply->received_at }} · Lead {{ $reply->lead_id ?? 'unmatched' }}</small><details><summary>Read message</summary><div class="message" dir="auto">{{ $reply->body }}</div></details>
@if($reply->kind === 'needs_review')<details><summary>Resolve this message</summary>
<p class="muted">Link only when you have verified the sender yourself. The agent never guesses from a name or subject.</p>
<form method="post" action="{{ route('macwill.review.reply', ['hash' => $reply->message_hash]) }}">@csrf
<label for="lead-{{ $reply->message_hash }}">CRM lead ID</label><input id="lead-{{ $reply->message_hash }}" name="leadId" inputmode="numeric" pattern="[0-9]+" maxlength="10">
<label for="note-{{ $reply->message_hash }}">Reason for this decision</label><input id="note-{{ $reply->message_hash }}" name="note" required maxlength="1000">
<label class="check" for="optout-{{ $reply->message_hash }}"><input id="optout-{{ $reply->message_hash }}" type="checkbox" name="optOut" value="1"> Sender asked to stop all contact</label>
<div class="actions"><button type="submit" name="action" value="link">Link to lead</button><button type="submit" name="action" value="dismiss" class="secondary">Close without linking</button></div>
</form></details>@endif
</article>
@empty<div class="empty">No replies recorded yet.</div>@endforelse
</section>
<section class="panel" aria-labelledby="intake-heading"><div class="eyebrow">Staff intake</div><h2 id="intake-heading">Research a CRM lead</h2>
<p class="muted">For a lead you added or corrected in the CRM. The request is stored with your name and delivered to the automation service when it is reachable. A lead that already has an introduction is refused.</p>
<form method="post" action="{{ route('macwill.review.research') }}">@csrf
<label for="intake-lead">CRM lead ID</label><input id="intake-lead" name="leadId" required inputmode="numeric" pattern="[0-9]+" maxlength="10">
<label for="intake-note">What changed and why research is needed</label><input id="intake-note" name="note" required maxlength="1000">
<div class="actions"><button type="submit">Request research</button></div></form>
</section>
<section class="panel" aria-labelledby="research-heading"><div class="eyebrow">Evidence exceptions</div><h2 id="research-heading">Needs a closer look</h2>
@forelse($profiles as $profile)@php($evidence = json_decode($profile->evidence, true))<article class="reply"><strong>{{ $evidence['name'] ?? 'Researcher' }}</strong><p>{{ str_replace('_', ' ', $profile->review_reason) }}</p><small>Lead {{ $profile->lead_id ?? 'not linked' }} · {{ $profile->identity_key }}</small><details><summary>Inspect source evidence</summary><pre>{{ json_encode($evidence, JSON_PRETTY_PRINT | JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES) }}</pre></details></article>
@empty<div class="empty">No research exceptions.</div>@endforelse
</section>
</div>
@endsection

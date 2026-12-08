@extends('macwill.layout')
@section('title', 'Review outreach')
@section('content')
<a href="{{ route('macwill.review.index') }}">← Review desk</a>
<div class="bar"><div><div class="eyebrow section">Evidence-backed outreach · Lead {{ $draft->lead_id }}</div><h1>{{ $evidence['name'] ?? 'Review outreach' }}</h1></div><span class="badge">{{ str_replace('_', ' ', $draft->status) }} / v{{ $draft->version }}</span></div>
<p class="muted">Review the evidence, then approve the exact saved version. Editing always clears approval.</p>
@if($control && ($control->opted_out || $control->replied_at))<div class="notice error">This contact has replied or opted out. Further automated outreach is blocked.</div>@endif
@if($draft->status === 'unknown')<div class="notice warning">Delivery is uncertain. Do not resend. Check the mailbox or transport records using Message-ID {{ $draft->message_id }}.</div>@endif
@if($draft->status === 'test_sent')<div class="notice">This message was captured locally for testing. No production delivery is claimed.</div>@endif
<div class="grid">
<section class="panel" aria-labelledby="message-heading"><div class="bar"><h2 id="message-heading">The message</h2><small>{{ strtoupper($draft->language) }} · {{ $draft->purpose }}</small></div>
<div class="fact"><span>To · verified professional contact</span>{{ $draft->recipient }}</div>
@if($draft->due_at)<div class="fact"><span>Earliest delivery · UTC · approval still required</span>{{ $draft->due_at }}</div>@endif
<h3>{{ $draft->subject }}</h3><div class="message" lang="{{ $draft->language }}" dir="{{ $draft->language === 'ar' ? 'rtl' : 'ltr' }}">{{ $draft->body }}</div>
<code class="hash">Version {{ $draft->version }} · SHA-256 {{ $draft->content_hash }}</code>
@if(in_array($draft->status, ['pending', 'approved']))
<div class="notice warning">Approval applies to the saved text above, not unsaved edits below. Transport mode: {{ config('macwill.mail_mode', 'disabled') }}.</div>
<div class="actions">
<form method="post" action="{{ route('macwill.review.decide', ['key' => $draft->draft_key]) }}">@csrf<input type="hidden" name="version" value="{{ $draft->version }}"><input type="hidden" name="action" value="approve"><button type="submit">Approve this version</button></form>
<form method="post" action="{{ route('macwill.review.decide', ['key' => $draft->draft_key]) }}">@csrf<input type="hidden" name="version" value="{{ $draft->version }}"><input type="hidden" name="action" value="reject"><button type="submit" class="danger">Reject draft</button></form>
</div>
<details class="section"><summary>Edit a new version</summary>
<form method="post" action="{{ route('macwill.review.decide', ['key' => $draft->draft_key]) }}">@csrf<input type="hidden" name="version" value="{{ $draft->version }}"><input type="hidden" name="action" value="edit">
<label for="subject">Subject</label><input id="subject" name="subject" required maxlength="250" value="{{ old('subject', $draft->subject) }}">
<label for="body">Message body</label><textarea id="body" name="body" required maxlength="10000" lang="{{ $draft->language }}" dir="auto">{{ old('body', $draft->body) }}</textarea>
<label for="sender">Authorized sender</label><select id="sender" name="senderConfigId"><option value="">No live sender selected</option>@foreach($senders as $sender)<option value="{{ $sender->id }}" @if($draft->sender_config_id == $sender->id) selected @endif>{{ $sender->sender_email }}</option>@endforeach</select>
<p class="muted">Saving creates version {{ $draft->version + 1 }}. Review it again before approving.</p><button type="submit" class="secondary">Save new version</button>
</form></details>
@endif
</section>
<aside>
@if(in_array($draft->status, ['sent', 'test_sent']) && (!$control || (!$control->opted_out && !$control->replied_at)))
<section class="panel"><h2>Plan a follow-up</h2><p class="muted">The Outreach Agent will prepare a new draft from this message's evidence. Choose the earliest delivery time; a reviewer must approve the new version.</p>
<form method="post" action="{{ route('macwill.review.followup', ['key' => $draft->draft_key]) }}">@csrf
<input type="hidden" name="requestId" value="{{ old('requestId', (string) Illuminate\Support\Str::uuid()) }}">
<label for="followup-due">Earliest delivery (ISO timestamp with timezone)</label><input id="followup-due" name="dueAt" required maxlength="35" placeholder="YYYY-MM-DDTHH:MM:SS+04:00" value="{{ old('dueAt') }}" aria-describedby="followup-hint">
<p id="followup-hint" class="muted">Include seconds and timezone, for example +04:00 for UAE. Choose a future time within 90 days.</p>
<label for="followup-note">Reason for follow-up</label><input id="followup-note" name="note" required maxlength="1000" value="{{ old('note') }}">
<div class="actions"><button type="submit">Request follow-up draft</button></div></form></section>
@endif
<section class="panel"><div class="eyebrow">Research Analyst</div><h2>Why this researcher?</h2><p>{{ $analysis['summary'] ?? 'No analysis available' }}</p><div class="fact"><span>Suggested service · interest not confirmed</span>{{ $analysis['service'] ?? 'Needs review' }}</div><p>{{ $analysis['reason'] ?? '' }}</p>
<div class="fact"><span>Institution / country</span>{{ $evidence['institution'] ?? 'Unknown' }} / {{ $evidence['country'] ?? 'Unknown' }}</div>
<h3>Publications & provenance</h3>
@foreach(($evidence['publications'] ?? []) as $publication)<div class="fact">@if(preg_match('/^https:\/\//i', $publication['url'] ?? ''))<a href="{{ $publication['url'] }}" target="_blank" rel="noopener noreferrer">{{ $publication['title'] }}</a>@else{{ $publication['title'] }}@endif<span>{{ $publication['year'] ?? 'Year unknown' }} · {{ $publication['source'] }}</span></div>@endforeach
@foreach(($evidence['contacts'] ?? []) as $contact)<div class="fact"><span>{{ $contact['kind'] }} source · {{ $contact['observedAt'] }}</span>@if(preg_match('/^https:\/\//i', $contact['source'] ?? ''))<a href="{{ $contact['source'] }}" target="_blank" rel="noopener noreferrer">{{ $contact['source'] }}</a>@endif</div>@endforeach
<details><summary>Full source evidence</summary><pre>{{ json_encode($evidence, JSON_PRETTY_PRINT | JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES) }}</pre></details>
</section>
<section class="panel"><h2>Decision history</h2>@foreach($history as $entry)<div class="fact"><strong>v{{ $entry->version }} · {{ $entry->action }}</strong><span>{{ $entry->actor }} · {{ $entry->created_at }}</span><details><summary>View recorded version</summary>@php($snapshot = json_decode($entry->snapshot, true))<strong>{{ $snapshot['subject'] ?? '' }}</strong><div class="message" dir="auto">{{ $snapshot['body'] ?? '' }}</div></details></div>@endforeach</section>
@if(!$control || !$control->opted_out)<section class="panel"><h2>Contact controls</h2><p class="muted">Record an opt-out that arrived by phone, in person, or outside this mailbox. Pending and approved outreach is cancelled immediately.</p>
<form method="post" action="{{ route('macwill.review.optout', ['leadId' => $draft->lead_id]) }}">@csrf
<label for="optout-note">Reason and source</label><input id="optout-note" name="note" required maxlength="1000">
<div class="actions"><button type="submit" class="danger">Record opt-out</button></div></form></section>@endif
</aside>
</div>
@endsection

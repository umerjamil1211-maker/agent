<?php

namespace App\Http\Controllers;

use App\Services\MacwillEventPublisher;
use App\Services\MacwillReviewActions;
use App\Services\MacwillWorkflow;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;

class AgentReviewController extends Controller
{
    private function reviewer(Request $request): string
    {
        abort_unless($request->user(), 401);
        $id = (string) $request->user()->getAuthIdentifier();
        abort_unless(in_array($id, array_map('strval', config('macwill.reviewer_ids', [])), true), 403, 'A configured Macwill reviewer account is required.');
        return $id;
    }

    public function index(Request $request)
    {
        $this->reviewer($request);
        $filter = $request->validate(['status' => 'sometimes|in:pending,approved,rejected,sent,test_sent,unknown,cancelled']);
        return view('macwill.index', [
            'drafts' => DB::table('agent_drafts')->where('status', $filter['status'] ?? 'pending')->orderBy('updated_at')->paginate(25),
            'status' => $filter['status'] ?? 'pending',
            'counts' => DB::table('agent_drafts')->selectRaw('status, COUNT(*) AS total')->groupBy('status')->pluck('total', 'status'),
            'profiles' => DB::table('agent_profiles')->whereNotNull('review_reason')->orderBy('updated_at')->limit(50)->get(),
            'replies' => DB::table('agent_replies')->orderBy('received_at', 'desc')->limit(50)->get(),
        ]);
    }

    public function show(Request $request, string $key)
    {
        $this->reviewer($request);
        $draft = DB::table('agent_drafts')->where('draft_key', $key)->first(); abort_unless($draft, 404);
        return view('macwill.draft', [
            'draft' => $draft, 'evidence' => json_decode($draft->evidence, true), 'analysis' => json_decode($draft->analysis, true),
            'control' => DB::table('agent_contact_controls')->where('lead_id', $draft->lead_id)->first(),
            'history' => DB::table('agent_draft_audit')->where('draft_key', $key)->orderBy('id', 'desc')->get(),
            // Never put SMTP passwords or hosts in a page payload.
            'senders' => DB::table('sending_mail_configs')->whereIn('id', config('macwill.allowed_sender_ids', []))->get(['id', 'sender_email']),
        ]);
    }

    public function decide(Request $request, string $key, MacwillWorkflow $service)
    {
        $actor = $this->reviewer($request);
        $input = $request->validate(['action' => 'required|in:edit,approve,reject', 'version' => 'required|integer|min:1',
            'subject' => 'required_if:action,edit|string|max:250', 'body' => 'required_if:action,edit|string|max:10000',
            'senderConfigId' => 'nullable|integer|min:1']);
        if ($input['action'] === 'edit') {
            abort_if(preg_match('/[\r\n]/', $input['subject']), 422, 'Subject cannot contain newlines');
            if (!empty($input['senderConfigId'])) abort_unless(in_array((string) $input['senderConfigId'], array_map('strval', config('macwill.allowed_sender_ids', [])), true), 422, 'Sender is not authorized');
        }
        $service->review($key, $input, $actor);
        return redirect()->route('macwill.review.show', ['key' => $key])->with('notice', $input['action'] === 'edit' ? 'New version saved. Approval is required again.' : 'Decision recorded. Delivery remains subject to current contact and sending controls.');
    }

    public function resolveReply(Request $request, string $hash, MacwillReviewActions $actions)
    {
        // The actor always comes from the session, never from the submitted form.
        $actor = $this->reviewer($request);
        $input = $request->validate(['action' => 'required|in:link,dismiss', 'leadId' => 'required_if:action,link|nullable|integer|min:1',
            'note' => 'required|string|max:1000', 'optOut' => 'nullable|boolean']);
        $actions->resolveReply($hash, $input, $actor);
        return redirect()->route('macwill.review.index')->with('notice', 'Reply resolution recorded with your name and reason.');
    }

    public function optOut(Request $request, string $leadId, MacwillReviewActions $actions)
    {
        $actor = $this->reviewer($request);
        $input = $request->validate(['note' => 'required|string|max:1000']);
        $actions->optOut((int) $leadId, $input['note'], $actor);
        return back()->with('notice', 'Opt-out recorded. Pending and approved outreach for this contact is cancelled.');
    }

    public function requestFollowup(Request $request, string $key, MacwillReviewActions $actions, MacwillEventPublisher $publisher)
    {
        $actor = $this->reviewer($request);
        $input = $request->validate(['requestId' => 'required|string|max:100', 'dueAt' => 'required|date', 'note' => 'required|string|max:1000']);
        $actions->requestFollowup($key, $input, $actor, $publisher);
        return redirect()->route('macwill.review.index')->with('notice', 'Follow-up drafting requested. The new message requires its own approval before delivery.');
    }

    public function requestResearch(Request $request, MacwillReviewActions $actions, MacwillEventPublisher $publisher)
    {
        $actor = $this->reviewer($request);
        $input = $request->validate(['leadId' => 'required|integer|min:1', 'note' => 'required|string|max:1000']);
        $actions->requestResearch((int) $input['leadId'], $input['note'], $actor, $publisher);
        return redirect()->route('macwill.review.index')->with('notice', 'Research requested. The event is stored and will be delivered when the automation service is reachable.');
    }
}

<?php

namespace App\Http\Controllers\API;

use App\Http\Controllers\Controller;
use App\Services\MacwillWorkflow;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;

class AgentWorkflowController extends Controller
{
    public function profiles(Request $r, MacwillWorkflow $service)
    {
        $data = $r->validate(['key' => 'required|string|max:150', 'existingLeadId' => 'nullable|integer|min:1',
            'candidate' => 'required|array', 'candidate.identityKey' => 'required|string|max:190', 'candidate.name' => 'required|string|max:250',
            'candidate.country' => 'nullable|string|size:2', 'candidate.contacts' => 'present|array|max:20',
            'candidate.contacts.*.kind' => 'required|in:email,phone', 'candidate.contacts.*.value' => 'required|string|max:250',
            'candidate.contacts.*.source' => 'required|url', 'candidate.contacts.*.observedAt' => 'required|date',
            'candidate.identityUncertain' => 'required|boolean', 'candidate.role' => 'nullable|string|max:250',
            'analysis' => 'required|array', 'qualification' => 'required|array', 'qualification.canDraft' => 'required|boolean']);
        return response()->json($service->saveProfile($data));
    }

    public function profile($id)
    {
        $row = DB::table('agent_profiles')->where('lead_id', (int) $id)->orderBy('updated_at', 'desc')->first();
        return response()->json(['candidate' => $row ? json_decode($row->evidence, true) : null]);
    }

    public function drafts(Request $r, MacwillWorkflow $service)
    {
        $data = $r->validate(['key' => 'required|string|max:150', 'leadId' => 'required|integer|min:1', 'draft' => 'required|array',
            'draft.recipient' => 'required|email|max:250', 'draft.channel' => 'required|in:email', 'draft.language' => 'required|in:en,ar',
            'draft.subject' => 'required|string|max:250', 'draft.body' => 'required|string|max:10000',
            'draft.citedPublicationIds' => 'required|array|min:1|max:5', 'evidence' => 'required|array', 'analysis' => 'required|array',
            'purpose' => 'sometimes|in:introduction,followup', 'dueAt' => 'nullable|date']);
        abort_if(preg_match('/[\r\n]/', $data['draft']['subject']), 422);
        return response()->json($service->saveDraft($data));
    }

    public function draft($key, MacwillWorkflow $service) { return response()->json($service->draft($key)); }
    public function context($key, MacwillWorkflow $service) { return response()->json($service->followupContext($key)); }
    public function send(Request $r, MacwillWorkflow $service)
    {
        return response()->json($service->send($r->validate(['key' => 'required|string|max:150', 'version' => 'required|integer|min:1', 'contentHash' => 'required|string|size:64'])));
    }
    public function lookup(Request $r, MacwillWorkflow $service)
    {
        $data = $r->validate(['key' => 'required|string|max:150']); return response()->json($service->lookup($data['key']));
    }
    public function decisions(Request $r)
    {
        $data = $r->validate(['keys' => 'present|array|max:200', 'keys.*' => 'required|string|max:150']);
        // Due dates gate delivery, never the propagation of rejection or contact cancellation.
        $rows = DB::table('agent_drafts')->whereIn('draft_key', $data['keys'])->where(function ($q) {
            $q->whereIn('status', ['rejected', 'cancelled'])->orWhere(function ($approved) {
                $approved->where('status', 'approved')->where(function ($due) {
                    $due->whereNull('due_at')->orWhere('due_at', '<=', now('UTC'));
                });
            });
        })->orderBy('updated_at')->limit(200)->get();
        return response()->json(['decisions' => $rows->map(function ($d) {
            return ['key' => $d->draft_key, 'decision' => $d->status, 'by' => $d->approved_by, 'version' => (int) $d->version, 'contentHash' => $d->content_hash];
        })]);
    }
    public function replies(Request $r, MacwillWorkflow $service)
    {
        $data = $r->validate(['messageId' => 'required|string|max:250', 'inReplyTo' => 'present|array|max:50',
            'inReplyTo.*' => 'string|max:250', 'from' => 'required|email|max:250', 'subject' => 'present|nullable|string|max:250',
            'text' => 'present|nullable|string|max:10000', 'receivedAt' => 'required|date']);
        // Global middleware converts empty strings to null; empty MIME fields are valid.
        $data['subject'] = $data['subject'] ?? '';
        $data['text'] = $data['text'] ?? '';
        return response()->json($service->recordReply($data));
    }
}

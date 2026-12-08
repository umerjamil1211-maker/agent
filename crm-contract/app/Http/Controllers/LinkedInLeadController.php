<?php

namespace App\Http\Controllers;

use App\Services\LinkedInClient;
use App\Services\LinkedInFailure;
use App\Services\LinkedInImport;
use App\Services\LinkedInOAuth;
use App\Services\LinkedInSync;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;

/**
 * Reviewer-only connector desk. Every mutation runs through the session-authenticated
 * web group, so CSRF protection applies, and every action is attributed to the signed
 * in reviewer rather than to anything submitted in the form.
 */
class LinkedInLeadController extends Controller
{
    private function reviewer(Request $request): string
    {
        abort_unless($request->user(), 401);
        $id = (string) $request->user()->getAuthIdentifier();
        abort_unless(in_array($id, array_map('strval', config('macwill.reviewer_ids', [])), true), 403,
            'A configured Macwill reviewer account is required.');
        return $id;
    }

    public function index(Request $request)
    {
        $this->reviewer($request);
        $connection = DB::table('agent_linkedin_connection')->first();
        return view('macwill.linkedin', [
            'configured' => LinkedInClient::isConfigured(),
            'redirectUri' => (string) config('macwill.linkedin.redirect_uri', ''),
            'testOnly' => (bool) config('macwill.linkedin.test_only', true),
            // The stored token is never rendered, only its state and expiry.
            'connection' => $connection ? (object) [
                'status' => $connection->status, 'scopes' => $connection->scopes,
                'expires_at_ms' => $connection->expires_at_ms, 'generation' => (int) $connection->generation,
                'connected_by' => $connection->connected_by, 'connected_at' => $connection->connected_at,
                'disconnected_by' => $connection->disconnected_by, 'disconnected_at' => $connection->disconnected_at,
            ] : null,
            'sources' => DB::table('agent_linkedin_sources')->orderBy('id')->get(),
            'forms' => DB::table('agent_linkedin_forms')->orderBy('organization_urn')->orderBy('form_id')
                ->orderBy('version_id')->get(),
            'submissions' => DB::table('agent_linkedin_submissions')->where('outcome', 'needs_review')
                ->orderBy('id')->limit(50)->get(),
            'counts' => DB::table('agent_linkedin_submissions')->selectRaw('outcome, COUNT(*) AS total')
                ->groupBy('outcome')->pluck('total', 'outcome'),
        ]);
    }

    public function connect(Request $request, LinkedInOAuth $oauth, LinkedInClient $client)
    {
        $actor = $this->reviewer($request);
        abort_unless(LinkedInClient::isConfigured(), 422, 'The LinkedIn connector is not configured.');
        // The state is random, single use, short lived and bound to this reviewer.
        $state = $oauth->begin($request->session(), $actor);
        return redirect()->away($client->authorizationUrl($state));
    }

    public function callback(Request $request, LinkedInOAuth $oauth, LinkedInClient $client)
    {
        $actor = $this->reviewer($request);
        if ($request->filled('error')) {
            return redirect()->route('macwill.linkedin.index')
                ->with('notice', 'LinkedIn authorization was not granted. Nothing was connected.');
        }
        $input = $request->validate(['code' => 'required|string|max:2048', 'state' => 'required|string|max:128']);
        $oauth->consume($request->session(), $input['state'], $actor);
        try {
            $token = $client->exchange($input['code']);
        } catch (LinkedInFailure $failure) {
            // The upstream body and the authorization code are never surfaced.
            return redirect()->route('macwill.linkedin.index')
                ->with('notice', 'LinkedIn authorization could not be completed (' . $failure->reason . '). Start again.');
        }
        $oauth->connect($actor, $token);
        return redirect()->route('macwill.linkedin.index')
            ->with('notice', 'LinkedIn is connected. Verify the organization and select the forms to import.');
    }

    public function discover(Request $request, LinkedInSync $sync)
    {
        $this->reviewer($request);
        $input = $request->validate(['organizationUrn' => 'required|string|max:190']);
        try {
            $forms = $sync->discoverForms($input['organizationUrn']);
        } catch (LinkedInFailure $failure) {
            return redirect()->route('macwill.linkedin.index')
                ->with('notice', 'LinkedIn could not be reached (' . $failure->reason . ').');
        }
        return redirect()->route('macwill.linkedin.index')
            ->with('notice', count($forms) . ' form version(s) verified through LinkedIn. Select one to import.');
    }

    public function selectSource(Request $request, LinkedInSync $sync)
    {
        $actor = $this->reviewer($request);
        $input = $request->validate([
            'organizationUrn' => 'required|string|max:190',
            'leadType' => 'required|string|max:30',
            'formUrn' => 'required|string|max:190',
            'importStartAt' => 'required|string|max:40',
            'enabled' => 'required|boolean',
            'testOnly' => 'required|boolean',
        ]);
        // The service insists on explicit booleans rather than inferring enablement.
        $input['enabled'] = $request->boolean('enabled');
        $input['testOnly'] = $request->boolean('testOnly');
        $sync->selectSource($input, $actor);
        return redirect()->route('macwill.linkedin.index')->with('notice', 'LinkedIn source saved.');
    }

    /** The request only makes durable work due; the scheduled command does the polling. */
    public function requestSync(Request $request, LinkedInSync $sync)
    {
        $actor = $this->reviewer($request);
        $count = $sync->requestSync($actor);
        return redirect()->route('macwill.linkedin.index')->with('notice',
            $count . ' source(s) queued. The scheduled command performs the import.');
    }

    public function disconnect(Request $request, LinkedInOAuth $oauth)
    {
        $actor = $this->reviewer($request);
        $oauth->disconnect($actor);
        return redirect()->route('macwill.linkedin.index')->with('notice',
            'LinkedIn disconnected. Synchronization stays paused until it is connected again.');
    }

    public function retry(Request $request, string $sourceId, LinkedInSync $sync)
    {
        $actor = $this->reviewer($request);
        $input = $request->validate(['note' => 'required|string|max:1000']);
        $sync->retry((int) $sourceId, $actor, $input['note']);
        return redirect()->route('macwill.linkedin.index')->with('notice', 'Retry recorded and audited.');
    }

    public function resolve(Request $request, string $key, LinkedInImport $import)
    {
        $actor = $this->reviewer($request);
        $input = $request->validate([
            'action' => 'required|in:link,create,dismiss',
            'leadId' => 'required_if:action,link|nullable|integer|min:1',
            'note' => 'required|string|max:1000',
            'acknowledgeDuplicates' => 'nullable|boolean',
        ]);
        $input['acknowledgeDuplicates'] = $request->boolean('acknowledgeDuplicates');
        $import->resolve($key, $input, $actor);
        return redirect()->route('macwill.linkedin.index')
            ->with('notice', 'Submission resolution recorded with your name and reason.');
    }
}

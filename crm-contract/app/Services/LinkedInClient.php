<?php

namespace App\Services;

use GuzzleHttp\Client;
use GuzzleHttp\Exception\ConnectException;
use GuzzleHttp\Exception\TransferException;

/**
 * The only place that talks to LinkedIn. Hosts are fixed, TLS is verified,
 * redirects are refused, responses are bounded, and every failure is classified
 * without carrying the upstream body or the access token.
 */
class LinkedInClient
{
    private const API = 'https://api.linkedin.com/rest';
    private const OAUTH = 'https://www.linkedin.com/oauth/v2';
    private const SCOPE = 'r_marketing_leadgen_automation';
    private const PAGE = 100;
    private const MAX_BYTES = 5000000;

    /** @var Client */
    private $http;

    public function __construct(Client $http = null)
    {
        $this->http = $http ?: new Client;
    }

    /**
     * A disabled or incomplete connector must never reach the network, so callers
     * can ask this before claiming any durable work.
     */
    public static function isConfigured(): bool
    {
        $c = (array) config('macwill.linkedin', []);
        return !empty($c['enabled']) && !empty($c['client_id']) && !empty($c['client_secret'])
            && preg_match('/^https:\/\/\S+$/', (string) ($c['redirect_uri'] ?? '')) === 1
            && preg_match('/^\d{6}$/', (string) ($c['version'] ?? '')) === 1;
    }

    private function settings(): array
    {
        if (!self::isConfigured()) throw new LinkedInFailure('not_configured');
        return (array) config('macwill.linkedin', []);
    }

    private function headers(string $token = null): array
    {
        $headers = ['Accept' => 'application/json', 'Linkedin-Version' => (string) $this->settings()['version'],
            'X-Restli-Protocol-Version' => '2.0.0'];
        if ($token !== null) $headers['Authorization'] = 'Bearer ' . $token;
        return $headers;
    }

    private function options(array $extra): array
    {
        return $extra + ['verify' => true, 'allow_redirects' => false, 'timeout' => 20,
            'connect_timeout' => 10, 'http_errors' => false, 'stream' => true];
    }

    private function retryAfter($response): ?int
    {
        $value = trim($response->getHeaderLine('Retry-After'));
        if ($value === '') return null;
        if (preg_match('/^\d{1,6}$/', $value)) return min(86400, (int) $value);
        $at = strtotime($value);
        if ($at === false || $at <= time()) return null;
        return min(86400, $at - time());
    }

    private function body($response): string
    {
        $stream = $response->getBody();
        $body = '';
        while (!$stream->eof()) {
            $chunk = $stream->read(65536);
            if ($chunk === '') break;
            $body .= $chunk;
            if (strlen($body) > self::MAX_BYTES) throw new LinkedInFailure('response_too_large');
        }
        return $body;
    }

    private function send(string $method, string $url, array $options): array
    {
        try {
            $response = $this->http->request($method, $url, $options);
        } catch (ConnectException $e) {
            throw new LinkedInFailure('timeout');
        } catch (TransferException $e) {
            throw new LinkedInFailure('upstream_unavailable');
        }
        $status = $response->getStatusCode();
        if ($status === 401 || $status === 403) throw new LinkedInFailure('reconnect_required');
        if ($status === 429) throw new LinkedInFailure('rate_limited', $this->retryAfter($response));
        if ($status >= 500) throw new LinkedInFailure('upstream_unavailable');
        if ($status < 200 || $status >= 300) throw new LinkedInFailure('unexpected_status');
        $decoded = json_decode($this->body($response), true);
        if (!is_array($decoded)) throw new LinkedInFailure('malformed_response');
        return $decoded;
    }

    public function authorizationUrl(string $state): string
    {
        $c = $this->settings();
        if (!preg_match('/^[A-Za-z0-9_-]{8,128}$/', $state)) throw new LinkedInFailure('invalid_request');
        return self::OAUTH . '/authorization?' . http_build_query([
            'response_type' => 'code', 'client_id' => $c['client_id'], 'redirect_uri' => $c['redirect_uri'],
            'state' => $state, 'scope' => self::SCOPE], '', '&', PHP_QUERY_RFC3986);
    }

    public function exchange(string $code): array
    {
        $c = $this->settings();
        if ($code === '' || strlen($code) > 2048) throw new LinkedInFailure('invalid_request');
        $token = $this->send('POST', self::OAUTH . '/accessToken', $this->options([
            'headers' => ['Accept' => 'application/json'],
            'form_params' => ['grant_type' => 'authorization_code', 'code' => $code,
                'client_id' => $c['client_id'], 'client_secret' => $c['client_secret'],
                'redirect_uri' => $c['redirect_uri']],
        ]));
        if (empty($token['access_token']) || !is_string($token['access_token'])) throw new LinkedInFailure('malformed_response');
        return ['access_token' => $token['access_token'], 'expires_in' => (int) ($token['expires_in'] ?? 0),
            'scope' => (string) ($token['scope'] ?? '')];
    }

    public function forms(string $token, string $organizationUrn, int $start): array
    {
        $this->settings();
        if ($token === '') throw new LinkedInFailure('reconnect_required');
        return $this->send('GET', self::API . '/leadForms', $this->options([
            'headers' => $this->headers($token),
            'query' => ['q' => 'owner', 'owner' => '(organization:' . $organizationUrn . ')',
                'start' => (string) $start, 'count' => (string) self::PAGE],
        ]));
    }

    public function form(string $token, string $formId): array
    {
        $this->settings();
        if ($token === '' || !preg_match('/^\d{1,20}$/', $formId)) throw new LinkedInFailure('invalid_request');
        return $this->send('GET', self::API . '/leadForms/' . $formId, $this->options([
            'headers' => $this->headers($token),
        ]));
    }

    /** @param object $source a row of agent_linkedin_sources */
    public function responses(string $token, object $source): array
    {
        $this->settings();
        if ($token === '') throw new LinkedInFailure('reconnect_required');
        return $this->send('GET', self::API . '/leadFormResponses', $this->options([
            'headers' => $this->headers($token),
            'query' => ['q' => 'owner', 'owner' => '(organization:' . $source->organization_urn . ')',
                'leadType' => '(leadType:' . $source->lead_type . ')',
                'versionedLeadGenFormUrn' => $source->form_urn,
                'submittedAtTimeRange' => '(start:' . (int) $source->window_start_ms . ',end:' . (int) $source->window_end_ms . ')',
                'start' => (string) (int) $source->page_start, 'count' => (string) self::PAGE,
                'limitedToTestLeads' => $source->test_only ? 'true' : 'false'],
        ]));
    }
}

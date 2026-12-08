<?php

// Included from web.php: session authentication and CSRF middleware both apply.
Route::middleware('auth')->prefix('agent-review')->group(function () {
    Route::get('/', 'AgentReviewController@index')->name('macwill.review.index');
    Route::get('drafts/{key}', 'AgentReviewController@show')->name('macwill.review.show');
    Route::post('drafts/{key}', 'AgentReviewController@decide')->name('macwill.review.decide');
    Route::post('drafts/{key}/followup', 'AgentReviewController@requestFollowup')->name('macwill.review.followup');
    Route::post('replies/{hash}', 'AgentReviewController@resolveReply')->name('macwill.review.reply');
    Route::post('contacts/{leadId}/opt-out', 'AgentReviewController@optOut')->name('macwill.review.optout');
    Route::post('research', 'AgentReviewController@requestResearch')->name('macwill.review.research');

    // LinkedIn Lead Sync connector desk. The callback is a GET because LinkedIn
    // redirects to it; every other mutation carries CSRF through the web group.
    Route::get('linkedin', 'LinkedInLeadController@index')->name('macwill.linkedin.index');
    Route::post('linkedin/connect', 'LinkedInLeadController@connect')->name('macwill.linkedin.connect');
    Route::get('linkedin/callback', 'LinkedInLeadController@callback')->name('macwill.linkedin.callback');
    Route::post('linkedin/discover', 'LinkedInLeadController@discover')->name('macwill.linkedin.discover');
    Route::post('linkedin/sources', 'LinkedInLeadController@selectSource')->name('macwill.linkedin.source');
    Route::post('linkedin/sources/{sourceId}/retry', 'LinkedInLeadController@retry')->name('macwill.linkedin.retry');
    Route::post('linkedin/sync', 'LinkedInLeadController@requestSync')->name('macwill.linkedin.sync');
    Route::post('linkedin/disconnect', 'LinkedInLeadController@disconnect')->name('macwill.linkedin.disconnect');
    Route::post('linkedin/submissions/{key}', 'LinkedInLeadController@resolve')->name('macwill.linkedin.resolve');
});

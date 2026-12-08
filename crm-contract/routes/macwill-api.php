<?php

Route::middleware('macwill.signature')->prefix('agent/workflow')->group(function () {
    Route::post('profiles', 'API\AgentWorkflowController@profiles');
    Route::get('profiles/{id}', 'API\AgentWorkflowController@profile')->where('id', '[0-9]+');
    Route::post('drafts', 'API\AgentWorkflowController@drafts');
    Route::get('drafts/{key}', 'API\AgentWorkflowController@draft');
    Route::get('drafts/{key}/context', 'API\AgentWorkflowController@context');
    Route::post('decisions', 'API\AgentWorkflowController@decisions');
    Route::post('send', 'API\AgentWorkflowController@send');
    Route::post('lookup', 'API\AgentWorkflowController@lookup');
    Route::post('replies', 'API\AgentWorkflowController@replies');
});

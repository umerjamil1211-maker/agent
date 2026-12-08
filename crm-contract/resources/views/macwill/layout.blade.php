<!doctype html>
<html lang="en">
<head>
    <meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <title>@yield('title', 'Review desk') · Macwill</title>
    <style>
        :root{--paper:#f5f3ec;--surface:#fffef9;--ink:#213830;--muted:#59675c;--line:#d4d9cc;--accent:#27634b;--warn:#865315;--danger:#9e3029;--space:24px}
        *{box-sizing:border-box}body{margin:0;background:var(--paper);color:var(--ink);font:16px/1.6 "Segoe UI",Tahoma,sans-serif}
        a{color:var(--accent);text-underline-offset:4px}a:hover{text-decoration-thickness:2px}button,input,textarea,select{font:inherit}
        :focus-visible{outline:3px solid #bc791e;outline-offset:4px}header{background:var(--ink);color:var(--paper);padding:22px max(24px,calc((100vw - 1250px)/2));display:flex;align-items:center;gap:32px}
        header a{color:var(--paper)}.brand{font:28px Georgia,serif;letter-spacing:-1px;text-decoration:none}.brand span{font:11px "Segoe UI",sans-serif;letter-spacing:2px;display:block;margin-top:4px}
        header nav{margin-left:auto;display:flex;gap:24px}main{max-width:1298px;margin:auto;padding:42px 24px 80px}.eyebrow{font-size:12px;font-weight:700;letter-spacing:2px;text-transform:uppercase;color:var(--muted)}
        h1,h2,h3{line-height:1.2}h1{font:clamp(34px,4vw,52px)/1.15 Georgia,serif;margin:10px 0 14px}h2{font:27px Georgia,serif;margin:0 0 20px}h3{font-size:17px;margin:20px 0 8px}
        p{margin:10px 0 18px}.muted,small{color:var(--muted)}.bar{display:flex;justify-content:space-between;align-items:center;gap:20px;flex-wrap:wrap}.badge{display:inline-block;border:1px solid var(--line);padding:3px 10px;font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:.7px;border-radius:4px;background:var(--surface)}
        .notice{border-left:4px solid var(--accent);padding:15px 20px;background:#e7eee1;margin:22px 0}.warning{border-left-color:var(--warn);background:#f7ead2}.error{border-left-color:var(--danger);background:#fae5df}.grid{display:grid;grid-template-columns:minmax(0,1.55fr) minmax(280px,1fr);gap:var(--space);align-items:start}
        .panel{background:var(--surface);border:1px solid var(--line);padding:28px;margin-top:24px}.section{margin-top:44px}.tabs{display:flex;gap:8px;flex-wrap:wrap;margin:28px 0 4px}.tabs a{padding:9px 15px;text-decoration:none;border:1px solid var(--line);border-radius:4px}.tabs a[aria-current]{background:var(--ink);color:var(--paper);border-color:var(--ink)}
        .table-wrap{overflow:auto}table{width:100%;border-collapse:collapse;text-align:left}th{font-size:11px;text-transform:uppercase;letter-spacing:1.4px;color:var(--muted);padding:12px;border-bottom:2px solid var(--line)}td{padding:18px 12px;border-bottom:1px solid var(--line);vertical-align:top}td:first-child{padding-left:0}code{font:12px/1.5 Consolas,monospace;overflow-wrap:anywhere}
        label{display:block;font-size:13px;font-weight:700;margin:18px 0 6px}input,textarea,select{width:100%;padding:12px;background:white;border:1px solid #aeb9a9;border-radius:3px;color:var(--ink)}textarea{min-height:290px;resize:vertical;line-height:1.7}
        .check{display:flex;gap:10px;align-items:center;font-weight:400}.check input{width:auto;min-width:20px;min-height:20px}
        button,.button{display:inline-block;min-height:44px;padding:10px 18px;border:1px solid var(--accent);background:var(--accent);color:white;text-decoration:none;cursor:pointer;border-radius:3px;font-weight:600}.secondary{background:transparent;color:var(--ink);border-color:#aeb9a9}.danger{background:transparent;color:var(--danger);border-color:var(--danger)}
        .actions{display:flex;gap:12px;align-items:center;flex-wrap:wrap;margin-top:20px}.actions form{margin:0}.message{white-space:pre-wrap;overflow-wrap:anywhere;line-height:1.85}.fact{padding:12px 0;border-bottom:1px solid var(--line)}.fact span{display:block;font-size:12px;color:var(--muted)}ul{padding-left:20px}.empty{padding:42px 10px;color:var(--muted);text-align:center}.hash{display:block;margin:12px 0;font-size:11px;color:var(--muted)}details{margin:16px 0}summary{cursor:pointer;font-weight:600}pre{white-space:pre-wrap;overflow-wrap:anywhere;font-size:12px}
        .pagination{display:flex;gap:12px;list-style:none}.pagination a,.pagination span{padding:5px 10px}.reply{border-top:1px solid var(--line);padding:20px 0}.reply:first-of-type{border-top:0}
        @media(max-width:800px){.grid{grid-template-columns:1fr}header{padding:18px 20px;gap:20px}header nav{gap:12px;font-size:13px}main{padding:28px 16px}.panel{padding:20px}.table-wrap{font-size:14px}}
    </style>
</head>
<body>
<header><a class="brand" href="{{ route('macwill.review.index') }}">Macwill<span>RESEARCH / SALES ENGINE</span></a><nav aria-label="Main navigation"><a href="{{ route('macwill.review.index') }}">Review desk</a><a href="{{ route('macwill.linkedin.index') }}">LinkedIn leads</a><a href="{{ url('/home') }}">Back to CRM</a></nav></header>
<main id="main">
    @if(session('notice'))<div class="notice" role="status">{{ session('notice') }}</div>@endif
    @if(isset($errors) && $errors->any())<div class="notice error" role="alert"><strong>Please check these fields.</strong><ul>@foreach($errors->all() as $error)<li>{{ $error }}</li>@endforeach</ul></div>@endif
    @yield('content')
</main>
</body>
</html>

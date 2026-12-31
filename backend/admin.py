"""Standalone loopback-only FishGuard reviewer console. Run python admin.py."""
import argparse
from collections import deque
from datetime import date
from getpass import getpass
import hashlib
import json
import os
from pathlib import Path
import secrets
from threading import Lock
import time

from fastapi import FastAPI, Form, Request
from fastapi.responses import RedirectResponse, Response
from fastapi.templating import Jinja2Templates
from starlette.concurrency import run_in_threadpool

from app.services import admin_operations as ops

HOST = "127.0.0.1:8011"
ORIGIN = "http://" + HOST
COOKIE = "fishguard_review"
CREDENTIALS = Path(os.getenv("LOCALAPPDATA", Path.home()))/"FishGuard"/"admin.json"
UI = Path(__file__).parent/"admin_ui"
templates = Jinja2Templates(directory=str(UI))
templates.env.filters["local"] = ops.local_time


def password_hash(password, salt):
    return hashlib.scrypt(password.encode(),salt=bytes.fromhex(salt),n=2**17,r=8,p=1,
                          maxmem=256*1024*1024).hex()


def configure():
    username = input("Admin username: ").strip()
    password = getpass("New password (15 or more characters): ")
    if not username or len(username)>80 or not 15<=len(password)<=256 or password!=getpass("Repeat password: "):
        raise SystemExit("Invalid username, password length or confirmation. Credentials unchanged.")
    salt = secrets.token_hex(16)
    data = dict(username=username,salt=salt,digest=password_hash(password,salt))
    CREDENTIALS.parent.mkdir(parents=True,exist_ok=True)
    temp = CREDENTIALS.with_suffix(".tmp")
    with temp.open("x", encoding="utf8") as out:
        json.dump(data,out)
    temp.replace(CREDENTIALS)


def create_app(credentials):
    app = FastAPI(openapi_url=None,docs_url=None,redoc_url=None)
    sessions = {}
    attempts = deque()
    login_lock = Lock()
    review_lock = Lock()

    def render(request, page, **data):
        return templates.TemplateResponse(request=request,name="console.html",
            context=dict(page=page,account=credentials["username"] if page!="login" else "",
                         csrf=getattr(request.state,"csrf",""),**data))

    @app.middleware("http")
    async def restrict(request: Request, call_next):
        if request.headers.get("host")!=HOST or request.client.host!="127.0.0.1":
            return Response(status_code=403)
        if request.method=="POST" and (request.headers.get("origin")!=ORIGIN or
                request.headers.get("content-type","").split(";")[0]!="application/x-www-form-urlencoded"):
            return Response(status_code=403)
        now = time.monotonic()
        for token,(expiry,_,_) in list(sessions.items()):
            if expiry<=now:
                sessions.pop(token,None)
        token = request.cookies.get(COOKIE)
        if request.url.path not in ("/login","/style.css"):
            if token not in sessions:
                return RedirectResponse("/login",303)
            request.state.csrf = sessions[token][1]
            deadline = sessions[token][2]
            sessions[token] = (min(now+1800,deadline), request.state.csrf, deadline)
        response = await call_next(request)
        response.headers.update({"Cache-Control":"no-store","Referrer-Policy":"same-origin",
            "X-Content-Type-Options":"nosniff","X-Frame-Options":"DENY",
            "Content-Security-Policy":"default-src 'none'; style-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'"})
        return response

    @app.get("/style.css")
    def style():
        return Response((UI/"style.css").read_bytes(),media_type="text/css")

    @app.get("/login")
    def login_page(request: Request):
        return render(request,"login")

    @app.post("/login")
    async def login(request: Request, username: str=Form(""), password: str=Form("")):
        with login_lock:
            now = time.monotonic()
            while attempts and attempts[0]<=now-300:
                attempts.popleft()
            if len(attempts)>=5:
                return render(request,"login",error="Too many attempts. Try again in five minutes.")
            attempts.append(now)
        digest = await run_in_threadpool(password_hash,password[:257],credentials["salt"])
        if not secrets.compare_digest(digest,credentials["digest"]) or username!=credentials["username"]:
            return render(request,"login",error="Incorrect username or password.")
        attempts.clear()
        sessions.clear()
        token = secrets.token_urlsafe(32)
        sessions[token] = (time.monotonic()+1800,secrets.token_urlsafe(32),time.monotonic()+7200)
        response = RedirectResponse("/",303)
        response.set_cookie(COOKIE,token,httponly=True,samesite="strict")
        return response

    def valid(request,csrf):
        return csrf.isascii() and secrets.compare_digest(csrf,request.state.csrf)

    @app.post("/logout")
    async def logout(request: Request, csrf: str=Form("")):
        if not valid(request,csrf):
            return Response(status_code=403)
        sessions.pop(request.cookies.get(COOKIE),None)
        response = RedirectResponse("/login",303)
        response.delete_cookie(COOKIE)
        return response

    @app.get("/")
    def overview(request: Request):
        return render(request,"overview",**ops.overview())

    @app.get("/history")
    def history(request: Request, issue: date | None=None):
        return render(request,"history",**ops.history(issue))

    @app.get("/notifications")
    def notifications(request: Request, issue: date | None=None, offset: int=0):
        return render(request,"notifications",**ops.notifications(issue,max(0,offset)))

    @app.get("/review")
    def review(request: Request):
        return render(request,"review",**ops.review())

    @app.post("/approve")
    def approve(request: Request, csrf: str=Form(""), ticket: str=Form(""), reviewer: str=Form(""),
                rationale: str=Form(""), acknowledge: str=Form(""), confirm: str=Form("")):
        if not valid(request,csrf):
            return Response(status_code=403)
        if (not ticket or not 1<=len(reviewer.strip())<=120 or not 1<=len(rationale.strip())<=5000
                or acknowledge!="yes" or confirm!="APPROVE"):
            return render(request,"notice",error="Enter your name and scientific rationale, acknowledge the limitations and type APPROVE.")
        if not review_lock.acquire(blocking=False):
            return render(request,"notice",error="An approval is already being processed.")
        try:
            issue = ops.approve(ticket,reviewer.strip(),rationale.strip(),credentials["username"])
        except Exception:
            return render(request,"notice",error="Approval could not be confirmed. Check publication history and reopen the current review. Expired, changed or failed snapshots cannot be approved.")
        finally:
            review_lock.release()
        return RedirectResponse("/history?issue="+str(issue),303)

    return app


if __name__=="__main__":
    import uvicorn
    parser = argparse.ArgumentParser()
    parser.add_argument("--reset-password",action="store_true")
    options = parser.parse_args()
    if options.reset_password or not CREDENTIALS.exists():
        configure()
    app = create_app(json.loads(CREDENTIALS.read_bytes()))
    uvicorn.run(app,host="127.0.0.1",port=8011,proxy_headers=False,access_log=False)

import os
import time
from datetime import datetime, timezone
from collections import deque
from typing import Annotated, Literal
from uuid import UUID

import httpx
from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field, StringConstraints, ValidationError, model_validator

from .tour_thread import confirmed, settings, reserve_ai_call

router = APIRouter(prefix='/api/v1/tour-chat')
Content = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=4000)]


class Message(BaseModel):
    model_config = ConfigDict(extra='forbid')
    role: Literal['user', 'assistant']
    content: Content


class TourRequest(BaseModel):
    model_config = ConfigDict(extra='forbid')
    request_id: UUID
    messages: list[Message] = Field(min_length=1, max_length=20)
    submit: bool = Field(strict=True)

    @model_validator(mode='after')
    def validate_history(self):
        if not any(message.role == 'user' for message in self.messages):
            raise ValueError('User message is required')
        if sum(len(message.content) for message in self.messages) > 16000:
            raise ValueError('Conversation is too long')
        return self


class TourResponse(BaseModel):
    model_config = ConfigDict(extra='forbid')
    reply: Content
    brief: str = Field(max_length=4000)
    ready: bool = Field(strict=True)
    submitted: bool = Field(strict=True)


@router.get('/config')
def config():
    return {'enabled': bool(os.getenv('TRIPBUILD_TOUR_WEBHOOK')), 'manager_enabled': bool(settings())}


@router.post('', response_model=TourResponse)
async def chat(payload: TourRequest, request: Request):
    url = os.getenv('TRIPBUILD_TOUR_WEBHOOK')
    if not url:
        raise HTTPException(503, 'Подбор индивидуального тура пока недоступен.')
    queue = request.app.state.tour_requests
    now = time.monotonic()
    while queue and now - queue[0] >= 60:
        queue.popleft()
    if len(queue) >= 12:
        raise HTTPException(429, 'Слишком много запросов. Повторите через минуту.', headers={'Retry-After': '60'})
    queue.append(now)
    limit = os.getenv('TRIPBUILD_TOUR_DAILY_LIMIT', '30' if os.getenv('RAILWAY_PUBLIC_DOMAIN') or os.getenv('TRIPBUILD_PUBLIC_ORIGIN') else '0')
    if limit.isdigit() and int(limit) > 0:
        reserve_ai_call(request.app.state.database, datetime.now(timezone.utc).date().isoformat(), int(limit))
    secret = os.getenv('TRIPBUILD_TOUR_WEBHOOK_SECRET')
    headers = {'X-Tour-Secret': secret} if secret else {}
    try:
        async with httpx.AsyncClient(timeout=45, follow_redirects=False) as client:
            upstream = await client.post(url, json=payload.model_dump(mode='json'), headers=headers)
            upstream.raise_for_status()
            result = TourResponse.model_validate(upstream.json())
    except httpx.TimeoutException:
        raise HTTPException(504, 'Помощник не ответил вовремя. Повторите запрос.') from None
    except (httpx.HTTPError, ValidationError, ValueError):
        raise HTTPException(502, 'Помощник временно недоступен. Повторите запрос.') from None
    if result.submitted and (not payload.submit or not result.ready):
        raise HTTPException(502, 'Некорректный статус заявки.')
    if result.submitted:
        confirmed(request.app.state.database, payload.request_id, result.brief,
                  [message.model_dump() for message in payload.messages], result.reply,
                  notify=getattr(request.app.state, 'crm_only', False))
    return result

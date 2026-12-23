from uuid import uuid4
from app.tour_thread import initialize, confirmed, connect, process_update, thread_data, customer_message, get_destination


def test_manager_can_reply_to_forwarded_message(tmp_path):
    path = tmp_path / 'demo.sqlite'
    request = uuid4()
    initialize(path)
    confirmed(path, request, 'Место: Турция; Даты: май')
    claim = {'update_id': 1, 'callback_query': {'message': {'chat': {'id': -123}, 'message_id': 7}, 'from': {'id': 42, 'first_name': 'Manager'}, 'data': f'take:{request}'}}
    assert process_update(path, -123, claim) == 'Вы приняли заявку.'
    with connect(path) as db:
        destination = db.execute('SELECT destination FROM tour_threads WHERE request_id=?', (str(request),)).fetchone()['destination']
        assert destination == 'Турция'
        db.execute('INSERT INTO tour_thread_messages(request_id,role,content,telegram_message_id) VALUES(?,?,?,?)', (str(request), 'user', 'test', 8))

    def reply(update, sender, original):
        process_update(path, -123, {'update_id': update, 'message': {'chat': {'id': -123}, 'from': {'id': sender}, 'reply_to_message': {'message_id': original}, 'text': 'reply'}})

    reply(2, 43, 8)
    reply(3, 42, 8)
    reply(3, 42, 8)
    reply(4, 42, 7)
    assert [message['role'] for message in thread_data(path, request)['messages']] == ['user', 'manager', 'manager']
    close = {'update_id': 5, 'callback_query': {'message': {'chat': {'id': -123}, 'message_id': 8}, 'from': {'id': 43, 'first_name': 'Other'}, 'data': f'close:{request}'}}
    assert process_update(path, -123, close) == 'Завершить заявку может только назначенный менеджер.'
    assert not thread_data(path, request)['closed']
    close['update_id'] = 6
    close['callback_query']['from']['id'] = 42
    assert process_update(path, -123, close) == 'Вы завершили заявку.'
    assert thread_data(path, request)['closed']
    reply(7, 42, 8)
    assert len(thread_data(path, request)['messages']) == 3


def test_customer_message_has_bounded_header():
    request = uuid4()
    assert get_destination('Бриф. Направление: Алтай\nДаты: июнь') == 'Алтай'
    assert get_destination('📍 Направление: Турция\n🗓 Сроки: 7 дней') == 'Турция'
    assert get_destination('Нет направления') == 'Индивидуальный тур'
    content = 'а' * 3800
    destination = get_destination('Место: ' + 'б' * 100)
    manager = 'м' * 120
    result = customer_message(request, destination, manager, content)
    assert len(result) <= 4096
    assert result.startswith(f'🧳 Заявка #{str(request)[-8:]} · ')
    assert result.endswith(content)
    assert manager in result
